import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import Preload from "../../src/model/Preload.js";
import {
  pglite,
  translateDriverDates,
} from "../../src/plugins/translate-driver-dates.js";

// The plugin is statement middleware that converts a driver's JS Dates to
// the ISO text core's codecs decode, under a declared zone convention. A
// FakeAdapter seeded with Dates stands in for a Date-minting driver (the
// rows it returns are the raw driver rows the plugin post-processes before
// core decodes them); the kysely integration proves the same against real
// PGlite Dates.

class Event extends Model.define("Event", "events", {
  id: Column.Int32,
  at: Column.Instant, //          timestamptz
  onDay: Column.PlainDate, //     date
  wall: Column.PlainDateTime, //  timestamp (without time zone)
}).base() {}

describe("translate-driver-dates", () => {
  test("converts driver Dates per kind under a preset", async () => {
    const adapter = new FakeAdapter(
      {
        events: [
          {
            id: 1,
            at: new Date("2026-01-15T08:30:00.000Z"), // instant: by epoch
            on_day: new Date("2026-01-15T00:00:00.000Z"), // date: PGlite UTC midnight
            wall: new Date(2026, 0, 15, 9, 0, 0), // timestamp: local-parsed
          },
        ],
      },
      { plugins: [translateDriverDates({ models: [Event], ...pglite })] },
    );
    const e = (await Event.on(adapter).first())!;
    expect(e.at.toString()).toBe("2026-01-15T08:30:00Z");
    expect(e.onDay.toString()).toBe("2026-01-15");
    expect(e.wall.toString()).toBe("2026-01-15T09:00:00");
  });

  test("instant needs no zone convention", async () => {
    // Only the instant column is a Date; the zoneless columns arrive as text
    // (a partially-configured driver), so no zone config is required at all.
    const adapter = new FakeAdapter(
      {
        events: [
          {
            id: 1,
            at: new Date("2026-01-15T08:30:00.000Z"),
            on_day: "2026-01-15",
            wall: "2026-01-15 09:00:00",
          },
        ],
      },
      { plugins: [translateDriverDates({ models: [Event] })] },
    );
    const e = (await Event.on(adapter).first())!;
    expect(e.at.toString()).toBe("2026-01-15T08:30:00Z");
    expect(e.onDay.toString()).toBe("2026-01-15");
  });

  test("a Date for a kind with no declared zone is refused loudly", async () => {
    const adapter = new FakeAdapter(
      {
        events: [
          {
            id: 1,
            at: "2026-01-15T08:30:00Z",
            on_day: new Date("2026-01-15T00:00:00.000Z"), // a Date, but no plainDate zone
            wall: "2026-01-15 09:00:00",
          },
        ],
      },
      // plainDateTime declared, plainDate NOT
      { plugins: [translateDriverDates({ models: [Event], plainDateTime: "local" })] },
    );
    await expect(Event.on(adapter).all()).rejects.toThrow(
      /no zone convention is declared for "plainDate"/,
    );
  });

  test("converts a plain temporal group key under its positional alias", async () => {
    const adapter = new FakeAdapter(
      {
        events: [
          { id: 1, at: new Date("2026-01-15T08:30:00.000Z"), on_day: "2026-01-15", wall: "2026-01-15 09:00:00" },
          { id: 2, at: new Date("2026-01-15T08:30:00.000Z"), on_day: "2026-01-16", wall: "2026-01-15 09:00:00" },
        ],
      },
      { plugins: [translateDriverDates({ models: [Event], ...pglite })] },
    );
    const groups = await Event.on(adapter)
      .groupBy((e) => e.at)
      .aggregate((g) => ({ n: g.count() }))
      .all();
    const [key] = [...groups.keys()];
    expect(key).toBeInstanceOf(Temporal.Instant);
    expect(groups.get(Temporal.Instant.from("2026-01-15T08:30:00Z"))).toEqual({ n: 2 });
  });

  test("a derived temporal group key converts like a column key, and refuses with the same message", async () => {
    const sameDay = Derivation.define("test.sameDay", Column.PlainDate)<Record<string, never>>(
      (value) => value,
    ).output(Column.PlainDate);
    const rows = () => ({
      events: [
        { id: 1, at: "2026-01-15T08:30:00Z", on_day: new Date("2026-01-15T00:00:00.000Z"), wall: "2026-01-15 09:00:00" },
      ],
    });
    const bare = new FakeAdapter(rows(), { plugins: [translateDriverDates({ models: [Event] })] });
    await expect(
      Event.on(bare)
        .groupBy((e) => sameDay(e.onDay))
        .aggregate((g) => ({ n: g.count() }))
        .all(),
    ).rejects.toThrow(/no zone convention is declared for "plainDate"/);
    const preset = new FakeAdapter(rows(), {
      plugins: [translateDriverDates({ models: [Event], ...pglite })],
    });
    const groups = await Event.on(preset)
      .groupBy((e) => sameDay(e.onDay))
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(groups.get(Temporal.PlainDate.from("2026-01-15"))).toEqual({ n: 1 });
  });

  test("descends into plain include children", async () => {
    class Session extends Model.define("Session", "sessions", {
      id: Column.Int32,
      conferenceId: Column.Int32.pipe(Column.foreignKey(() => Conference)),
      startsAt: Column.Instant,
    })
      .associations(
        (Base) =>
          class extends Base {
            conference = Association.belongsTo(Conference);
          },
      )
      .base() {}
    class Conference extends Model.define("Conference", "conferences", {
      id: Column.Int32,
      openedAt: Column.Instant,
    })
      .associations(
        (Base) =>
          class extends Base {
            sessions = Association.hasMany(Session, { inverse: (s) => s.conference });
          },
      )
      .base() {}
    const adapter = new FakeAdapter(
      {
        conferences: [
          { id: 1, opened_at: new Date("2026-03-01T09:00:00.000Z") },
        ],
        sessions: [
          { id: 10, conference_id: 1, starts_at: new Date("2026-03-01T10:15:00.000Z") },
          { id: 11, conference_id: 1, starts_at: new Date("2026-03-01T11:45:00.000Z") },
        ],
      },
      {
        plugins: [
          translateDriverDates({ models: [Conference, Session], ...pglite }),
        ],
      },
    );
    const conf = (await Conference.on(adapter).includes({ sessions: {} }).first())!;
    expect(conf.openedAt.toString()).toBe("2026-03-01T09:00:00Z");
    expect(conf.sessions.map((s) => s.startsAt.toString())).toEqual([
      "2026-03-01T10:15:00Z",
      "2026-03-01T11:45:00Z",
    ]);
  });

  test("descends into polymorphic include children, each by its own target's columns", async () => {
    class Slide extends Model.define("Slide", "slides", {
      id: Column.Int32,
      talkId: Column.Int32,
      shownAt: Column.Instant,
    })
      .associations(
        (Base) =>
          class extends Base {
            talk = Association.belongsTo(Talk);
          },
      )
      .base() {}
    // the two targets share an id and a column name, not the column's kind
    class Talk extends Model.define("Talk", "talks", { id: Column.Int32, startsAt: Column.Instant })
      .associations(
        (Base) =>
          class extends Base {
            slides = Association.hasMany(Slide, { inverse: (s) => s.talk });
          },
      )
      .base() {}
    class Exhibit extends Model.define("Exhibit", "exhibits", {
      id: Column.Int32,
      startsAt: Column.PlainDate,
    }).base() {}
    class Comment extends Model.define("Comment", "comments", {
      id: Column.Int32,
      ...Column.PolymorphicRef.columns.nullable({ subjectType: "type", subjectId: "id" }, () => [Talk, Exhibit]),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Talk, Exhibit]);
          },
      )
      .base() {}
    const date = () => new Date("2026-03-01T00:00:00.000Z");
    const models = [Comment, Talk, Exhibit, Slide];
    const adapter = new FakeAdapter(
      {
        comments: [
          { id: 1, subject_type: "Talk", subject_id: 1 },
          { id: 2, subject_type: "Exhibit", subject_id: 1 },
          { id: 3, subject_type: "Talk", subject_id: 1 }, // shares comment 1's talk
          { id: 4, subject_type: null, subject_id: null },
        ],
        talks: [{ id: 1, starts_at: date() }],
        exhibits: [{ id: 1, starts_at: date() }],
        slides: [{ id: 7, talk_id: 1, shown_at: date() }],
      },
      { models, plugins: [translateDriverDates({ models, ...pglite })] },
    );
    const whole = await Comment.on(adapter).includes({ subject: {} }).all();
    expect(whole.map((comment) => (comment.toJSON() as any).subject?.startsAt?.toString())).toEqual([
      "2026-03-01T00:00:00Z",
      "2026-03-01",
      "2026-03-01T00:00:00Z",
      undefined,
    ]);
    const narrowed = await Comment.on(adapter)
      .includes({
        subject: [
          Preload.is(Talk, { slides: {} }),
          Preload.is(Talk, Preload.annotate(Talk, (t) => ({ begins: t.startsAt }))),
        ],
      })
      .where({ id: 1 })
      .all();
    const talk: any = (narrowed[0] as any).subject.is(Talk);
    expect(talk.begins.toString()).toBe("2026-03-01T00:00:00Z");
    expect(talk.slides.map((slide: any) => slide.shownAt.toString())).toEqual(["2026-03-01T00:00:00Z"]);
  });
});
