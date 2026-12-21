import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";

// Derivation.startOf (derived-values.md "Core's derivations"): the node it
// builds and the arguments it refuses. Parity with Postgres across units,
// zones and positions is pinned in tests/integration ("Derivation.startOf
// on real SQL"), which runs every case on the matcher as well.

class Visit extends Model.define("Visit", "visits", {
  id: Column.Int32,
  at: Column.Nullable(Column.Instant),
  onDay: Column.PlainDate,
  label: Column.String,
}).base() {}

const fake = () =>
  new FakeAdapter(
    {
      visits: [
        { id: 1, at: Temporal.Instant.from("2026-03-08T07:30:00Z"), on_day: "2026-03-08", label: "a" },
        { id: 2, at: Temporal.Instant.from("2026-03-09T07:30:00Z"), on_day: "2026-03-09", label: "b" },
        { id: 3, at: null, on_day: "2026-03-09", label: "c" },
      ],
    },
    { models: [Visit] },
  );

describe("Derivation.startOf", () => {
  test("builds one derived node with the unit and the zone as plain arguments", async () => {
    const adapter = fake();
    const rows = await Visit.on(adapter)
      .where((v) =>
        Derivation.startOf(v.at, { unit: "week", timeZone: "America/Chicago" }).eq(
          Temporal.Instant.from("2026-03-02T06:00:00Z"),
        ),
      )
      .all();
    // Sunday the 8th closes the week that began on Monday the 2nd; the 9th opens the next
    expect(rows.map((v) => v.id)).toEqual([1]);
    const query = (adapter.calls.at(-1) as { query: Query.Select }).query;
    expect(json(query.conditions)).toEqual([
      {
        operand: {
          derived: {
            of: { column: "at" },
            name: "orm.time.startOf",
            args: { unit: "week", timeZone: "America/Chicago" },
            kind: "instant",
          },
        },
        op: "eq",
        value: "2026-03-02T06:00:00Z",
      },
    ]);
  });

  test("a null instant has no start", async () => {
    const rows = await Visit.on(fake())
      .select((v) => ({ id: v.id, day: Derivation.startOf(v.at, { unit: "day", timeZone: "UTC" }) }))
      .order((v) => v.id)
      .all();
    expect(rows.map((row) => row.day?.toString() ?? null)).toEqual([
      "2026-03-08T00:00:00Z",
      "2026-03-09T00:00:00Z",
      null,
    ]);
  });

  test("an unknown unit is refused when the node is built, listing the units", () => {
    expect(() =>
      Visit.where((v) => Derivation.startOf(v.at, { unit: "quarter" as never, timeZone: "UTC" }).isNull()),
    ).toThrow(/orm\.time\.startOf.*"quarter" is not one of hour, day, week, month, year/);
  });

  test("an unknown zone, a missing zone and a UTC offset are refused when the node is built", () => {
    const build = (timeZone: string) =>
      Visit.where((v) => Derivation.startOf(v.at, { unit: "day", timeZone }).isNull());
    expect(() => build("Mars/Olympus")).toThrow(/"Mars\/Olympus" is not a named time zone.*America\/Chicago/);
    expect(() => build("")).toThrow(/not a named time zone/);
    expect(() => build(undefined as never)).toThrow(/not a named time zone/);
    // Postgres reads "+05:00" as five hours west of UTC, ISO 8601 as five hours east
    expect(() => build("+05:00")).toThrow(/"\+05:00" is not a named time zone.*offset/);
    // Postgres reads CET as a fixed offset, Temporal as a zone with daylight saving
    expect(() => build("CET")).toThrow(/"CET" is not a named time zone.*abbreviation/);
    expect(() => build("America/Chicago")).not.toThrow();
    expect(() => build("UTC")).not.toThrow();
  });

  test("a ref that is not an instant is refused by name when the types cannot see it", () => {
    expect(() =>
      Visit.where((v) => Derivation.startOf(v.onDay as unknown as typeof v.at, { unit: "day", timeZone: "UTC" }).isNull()),
    ).toThrow(/"orm\.time\.startOf" takes instant input, and the operand yields plainDate/);
  });
});
