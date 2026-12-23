import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import type Adapter from "../../src/query/Adapter.js";
import type { Case } from "./narrowing-cases.js";

// `is(Target)` over the two layouts that store a polymorphic reference in
// one column (docs/implemented/polymorphic-narrowing.md, "Delimited and
// JSON layouts"). A Slip holds the same reference twice, as text and as
// json, so every case below runs once per layout with one expected answer.

export class Area extends Model.define("Area", "areas", { id: Column.Int32, name: Column.String }).base() {}

export class Service extends Model.define("Booking::Service", "services", {
  id: Column.Int32,
  areaId: Column.Nullable(Column.Int32),
  name: Column.String,
  price: Column.Nullable(Column.Int32),
})
  .associations(
    (Base) =>
      class extends Base {
        area = Association.belongsTo(Area);
        notes = Association.hasMany(ServiceNote, { inverse: (n) => n.service });
        textSlips = Association.hasMany(Slip, { inverse: (s) => s.text });
        jsonSlips = Association.hasMany(Slip, { inverse: (s) => s.json });
      },
  )
  .scope({ priced: (q) => q.where((s) => s.price.gt(0)) })
  .base() {}

export class ServiceNote extends Model.define("ServiceNote", "service_notes", {
  id: Column.Int32,
  serviceId: Column.Int32,
})
  .associations(
    (Base) =>
      class extends Base {
        service = Association.belongsTo(Service);
      },
  )
  .base() {}

/** Text ids, one of them shaped like a number and one holding the delimiter. */
export class Room extends Model.define("Booking::Room", "rooms", { id: Column.String, name: Column.String }).base() {}

/** 19-digit ids, past what a JSON number holds exactly. */
export class Ledger extends Model.define("Ledger", "ledgers", { id: Column.Int64.bigint, name: Column.String }).base() {}

/** A `uuid` column on Postgres. */
export class Guest extends Model.define("Guest", "guests", {
  id: Column.String.pipe(Column.dbType("uuid")),
  name: Column.String,
}).base() {}

export class Slip extends Model.define("Slip", "slips", {
  id: Column.Int32,
  textRef: Column.Nullable(Column.PolymorphicRef.delimited.delimiter("|")(() => [Service, Room, Ledger, Guest])),
  jsonRef: Column.Nullable(Column.PolymorphicRef.json(() => [Service, Room, Ledger, Guest])),
})
  .associations(
    (Base) =>
      class extends Base {
        text = Association.belongsTo.polymorphic([Service, Room, Ledger, Guest]);
        json = Association.belongsTo.polymorphic([Service, Room, Ledger, Guest]);
      },
  )
  .base() {}

export class Stamp extends Model.define("Stamp", "stamps", { id: Column.Int32, slipId: Column.Nullable(Column.Int32) })
  .associations(
    (Base) =>
      class extends Base {
        slip = Association.belongsTo(Slip);
      },
  )
  .base() {}

export const singleColumnModels = [Area, Service, ServiceNote, Room, Ledger, Guest, Slip, Stamp];

const GUEST = "0b8f7a52-6c1d-4e0f-9a3b-5d2c8e7f6a10";
const BIG = 9223372036854775807n;

/** One reference in both stored forms. */
const refs = (type: string, id: number | string | bigint) => ({
  text_ref: `${type}|${id}`,
  json_ref: JSON.stringify({ id: typeof id === "bigint" ? id.toString() : id, type }),
});

export const singleColumnSeed = () => ({
  areas: [
    { id: 1, name: "Baths" },
    { id: 2, name: "Gym" },
  ],
  services: [
    { id: 1, area_id: 1, name: "Massage", price: 90 },
    { id: 2, area_id: 2, name: "Boxing", price: null },
    { id: 3, area_id: null, name: "Yoga", price: 20 },
  ],
  service_notes: [
    { id: 1, service_id: 1 },
    { id: 2, service_id: 1 },
    { id: 3, service_id: 3 },
  ],
  rooms: [
    { id: "7", name: "Seven" },
    { id: "a|b", name: "Split" },
  ],
  ledgers: [
    { id: BIG, name: "Largest" },
    { id: 9007199254740993n, name: "Odd" },
  ],
  guests: [{ id: GUEST, name: "Ada" }],
  slips: [
    { id: 1, ...refs("Booking::Service", 1) },
    { id: 2, ...refs("Booking::Service", 2) },
    { id: 3, ...refs("Booking::Service", 3) },
    { id: 4, ...refs("Booking::Room", "7") },
    { id: 5, ...refs("Booking::Room", "a|b") },
    { id: 6, ...refs("Ledger", BIG) },
    { id: 7, ...refs("Guest", GUEST) },
    { id: 8, text_ref: null, json_ref: null },
    // names a service that is gone
    { id: 9, ...refs("Booking::Service", 99) },
    { id: 10, ...refs("Booking::Service", 1) },
    { id: 11, ...refs("Ledger", 9007199254740993n) },
  ],
  stamps: [
    { id: 1, slip_id: 1 },
    { id: 2, slip_id: 4 },
    { id: 3, slip_id: 8 },
    { id: 4, slip_id: null },
    { id: 5, slip_id: 3 },
  ],
});

export const singleColumnTables = [
  "areas",
  "services",
  "service_notes",
  "rooms",
  "ledgers",
  "guests",
  "slips",
  "stamps",
] as const;

const ids = async (relation: { all(): PromiseLike<readonly { readonly id: number }[]> }) =>
  (await relation.all()).map((record) => record.id);

/** Every case for one layout's member. */
const casesFor = (member: "text" | "json"): readonly Case[] => {
  const slips = (name: string, where: (s: any) => any, expected: readonly number[]): Case => ({
    name: `${member}: ${name}`,
    read: (adapter: Adapter) => ids(Slip.on(adapter).where(where).order((s) => s.id)),
    expected,
  });
  const read = (name: string, run: (adapter: Adapter) => PromiseLike<unknown>, expected: unknown): Case => ({
    name: `${member}: ${name}`,
    read: run,
    expected,
  });
  return [
    slips("some(): the row exists and is the target", (s) => s[member].is(Service).some(), [1, 2, 3, 10]),
    slips("some(): text ids", (s) => s[member].is(Room).some(), [4, 5]),
    slips("some(): 19-digit ids, exactly", (s) => s[member].is(Ledger).some((l: any) => l.name.eq("Odd")), [11]),
    slips("some(): the largest 64-bit id", (s) => s[member].is(Ledger).some((l: any) => l.name.eq("Largest")), [6]),
    slips("some(): a uuid id", (s) => s[member].is(Guest).some(), [7]),
    slips("some(builder)", (s) => s[member].is(Service).some((v: any) => v.name.like("%o%")), [2, 3]),
    slips("some(scope)", (s) => s[member].is(Service).some(Service.scopes.priced), [1, 3, 10]),
    slips(
      "some, through the target's has side",
      (s) => s[member].is(Service).some((v: any) => v.notes.some((n: any) => n.id.eq(2))),
      [1, 10],
    ),
    slips(
      "some, referencing a column of the enclosing row",
      (s) => s[member].is(Service).some((v: any) => v.id.eq(s.id)),
      [1, 2, 3],
    ),
    slips("none(): other targets, a null reference, a missing row", (s) => s[member].is(Service).none(), [4, 5, 6, 7, 8, 9, 11]),
    slips("none(builder)", (s) => s[member].is(Service).none((v: any) => v.name.eq("Massage")), [2, 3, 4, 5, 6, 7, 8, 9, 11]),
    slips(
      "none, referencing a column of the enclosing row",
      (s) => s[member].is(Service).none((v: any) => v.id.eq(s.id)),
      [4, 5, 6, 7, 8, 9, 10, 11],
    ),
    slips(
      "every(builder): only a target row that fails is out",
      (s) => s[member].is(Service).every((v: any) => v.name.eq("Massage")),
      [1, 4, 5, 6, 7, 8, 9, 10, 11],
    ),
    slips(
      "every: an UNKNOWN filter cannot witness against the row",
      (s) => s[member].is(Service).every((v: any) => v.price.gt(50)),
      [1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
    ),
    // As on a type and id pair: naming another target makes some() false,
    // and only a null reference leaves it unknown.
    slips("not(some()): other targets pass, a null reference does not", (s) => Model.not(s[member].is(Service).some()), [
      4, 5, 6, 7, 9, 11,
    ]),
    slips(
      "not(some), referencing a column of the enclosing row",
      (s) => Model.not(s[member].is(Service).some((v: any) => v.id.eq(s.id))),
      [4, 5, 6, 7, 8, 9, 10, 11],
    ),
    slips(
      "a union over two targets",
      (s) =>
        Model.or(
          s[member].is(Service).some((v: any) => v.name.eq("Yoga")),
          s[member].is(Room).some((r: any) => r.name.eq("Split")),
        ),
      [3, 5],
    ),
    // scalars
    slips("compare with a value", (s) => s[member].is(Service).price.gte(20), [1, 3, 10]),
    slips("neq skips rows with no value", (s) => s[member].is(Service).name.neq("Yoga"), [1, 2, 10]),
    slips("isNull", (s) => s[member].is(Service).price.isNull(), [2, 4, 5, 6, 7, 8, 9, 11]),
    slips("compare with a column of the row itself", (s) => s[member].is(Service).id.eq(s.id), [1, 2, 3]),
    slips("a further singular step", (s) => s[member].is(Service).area.name.eq("Gym"), [2]),
    slips("an aggregate at the end", (s) => s[member].is(Service).notes.count().gte(2), [1, 10]),
    slips("an aggregate over no row counts 0", (s) => s[member].is(Service).notes.count().eq(0), [2, 4, 5, 6, 7, 8, 9, 11]),
    read(
      "order, NULLs placed last",
      (adapter) =>
        ids(
          Slip.on(adapter)
            .order((s: any) => s[member].is(Service).name, "asc", { nulls: "last" })
            .order((s) => s.id),
        ),
      [2, 1, 10, 3, 4, 5, 6, 7, 8, 9, 11],
    ),
    read(
      "select: every target, a further step, aggregates",
      async (adapter) =>
        Slip.on(adapter)
          .order((s) => s.id)
          .select((s) => ({
            service: s[member].is(Service).name,
            room: s[member].is(Room).name,
            ledger: s[member].is(Ledger).name,
            guest: s[member].is(Guest).name,
            area: s[member].is(Service).area.name,
            notes: s[member].is(Service).notes.count(),
          }))
          .all(),
      [
        { service: "Massage", room: null, ledger: null, guest: null, area: "Baths", notes: 2 },
        { service: "Boxing", room: null, ledger: null, guest: null, area: "Gym", notes: 0 },
        { service: "Yoga", room: null, ledger: null, guest: null, area: null, notes: 1 },
        { service: null, room: "Seven", ledger: null, guest: null, area: null, notes: 0 },
        { service: null, room: "Split", ledger: null, guest: null, area: null, notes: 0 },
        { service: null, room: null, ledger: "Largest", guest: null, area: null, notes: 0 },
        { service: null, room: null, ledger: null, guest: "Ada", area: null, notes: 0 },
        { service: null, room: null, ledger: null, guest: null, area: null, notes: 0 },
        { service: null, room: null, ledger: null, guest: null, area: null, notes: 0 },
        { service: "Massage", room: null, ledger: null, guest: null, area: "Baths", notes: 2 },
        { service: null, room: null, ledger: "Odd", guest: null, area: null, notes: 0 },
      ],
    ),
    read(
      "annotate",
      async (adapter) =>
        (
          await Slip.on(adapter)
            .where((s) => s.id.in([1, 4, 8]))
            .annotate((s) => ({ service: s[member].is(Service).name, notes: s[member].is(Service).notes.count() }))
            .order((s) => s.id)
            .all()
        ).map((s) => [s.id, s.service, s.notes]),
      [
        [1, "Massage", 2],
        [4, null, 0],
        [8, null, 0],
      ],
    ),
    // the reference is on a table inside the subquery, not on the row the
    // query starts from
    read(
      "through a belongsTo first",
      async (adapter) =>
        Stamp.on(adapter)
          .order((s) => s.id)
          .select((s) => ({
            service: s.slip[member].is(Service).name,
            room: s.slip[member].is(Room).name,
            notes: s.slip[member].is(Service).notes.count(),
          }))
          .all(),
      [
        { service: "Massage", room: null, notes: 2 },
        { service: null, room: "Seven", notes: 0 },
        { service: null, room: null, notes: 0 },
        { service: null, room: null, notes: 0 },
        { service: "Yoga", room: null, notes: 1 },
      ],
    ),
    read(
      "nested inside another association's builder",
      (adapter) =>
        ids(
          Stamp.on(adapter)
            .where((s) => s.slip.some((l) => l[member].is(Service).some((v) => v.price.gt(0))))
            .order((s) => s.id),
        ),
      [1, 5],
    ),
    read(
      "nested, referencing a column of the enclosing row",
      (adapter) =>
        ids(
          Stamp.on(adapter)
            .where((s) => s.slip.some((l) => l[member].is(Service).some((v) => v.id.eq(l.id))))
            .order((s) => s.id),
        ),
      [1, 5],
    ),
    read(
      "count and exists",
      async (adapter) => {
        const priced = Slip.on(adapter).where((s) => s[member].is(Service).some((v) => v.price.gt(0)));
        return [await priced.count(), await priced.exists()];
      },
      [3, true],
    ),
  ];
};

export const singleColumnCases: readonly Case[] = [...casesFor("text"), ...casesFor("json")];

// ---- references the ORM never writes ----
// The values the parse was measured against (the record's "Matcher parity
// for the single-column layouts"), with the id `is(Service)` reads from
// each, or null.

type Odd = { readonly stored: string | null; readonly id: number | null };

export const oddJson: readonly Odd[] = [
  { stored: '{"id":7,"type":"Booking::Service"}', id: 7 },
  { stored: '{"type": "Booking::Service", "id": 7.0}', id: 7 },
  { stored: '{"id":70e-1,"type":"Booking::Service"}', id: 7 },
  { stored: '{"id":"7","type":"Booking::Service"}', id: null },
  { stored: '{"id":7.5,"type":"Booking::Service"}', id: null },
  { stored: '{"id":7,"type":"Booking::Service","x":1}', id: null },
  { stored: '{"id":7,"type":"Booking::Room"}', id: null },
  { stored: '{"id":null,"type":"Booking::Service"}', id: null },
  { stored: '{"type":"Booking::Service"}', id: null },
  { stored: '{"id":1e30,"type":"Booking::Service"}', id: null },
  { stored: '{"id":-0,"type":"Booking::Service"}', id: 0 },
  { stored: "[1]", id: null },
  { stored: '"x"', id: null },
  { stored: "null", id: null },
  { stored: "7", id: null },
  { stored: null, id: null },
];

export const oddText: readonly Odd[] = [
  { stored: "Booking::Service|7", id: 7 },
  { stored: "Booking::Service|07", id: null },
  { stored: "Booking::Service|+7", id: null },
  { stored: "Booking::Service|-7", id: -7 },
  { stored: "Booking::Service|-0", id: null },
  { stored: "Booking::Service|0", id: 0 },
  { stored: "Booking::Service| 7", id: null },
  { stored: "Booking::Service|7 ", id: null },
  { stored: "Booking::Service|7\n", id: null },
  { stored: "Booking::Service|7|1", id: null },
  { stored: "booking::service|7", id: null },
  { stored: "Booking::Service|", id: null },
  { stored: "Booking::Service", id: null },
  { stored: "Booking::Room|7", id: null },
  { stored: "Booking::Service|99999999999999999999999", id: null },
  { stored: "", id: null },
  { stored: null, id: null },
];

/** Bounds, bigint and uuid forms beside the measured values: the type
 * argument picks the target, `id` is what the parse gives. `asText` is what
 * it gives where a uuid is kept as text (SQLite, MySQL and memory), when
 * that differs from Postgres, whose `uuid` columns hold one spelling. */
export const oddOthers: readonly {
  readonly target: "service" | "ledger" | "guest";
  readonly json: string;
  readonly text: string;
  readonly id: string | null;
  readonly asText?: string;
}[] = [
  // the smallest 64-bit integer, whose absolute value is past the largest
  { target: "service", json: '{"id":-9223372036854775808,"type":"Booking::Service"}', text: "Booking::Service|-9223372036854775808", id: null },
  // 2^53 - 1 is the last whole number a JSON number holds exactly
  { target: "service", json: '{"id":9007199254740991,"type":"Booking::Service"}', text: "Booking::Service|9007199254740991", id: "9007199254740991" },
  { target: "service", json: '{"id":9007199254740992,"type":"Booking::Service"}', text: "Booking::Service|9007199254740992", id: null },
  { target: "service", json: '{"id":-9007199254740992,"type":"Booking::Service"}', text: "Booking::Service|-9007199254740992", id: null },
  { target: "ledger", json: '{"id":"9223372036854775807","type":"Ledger"}', text: "Ledger|9223372036854775807", id: "9223372036854775807" },
  { target: "ledger", json: '{"id":"-9223372036854775808","type":"Ledger"}', text: "Ledger|-9223372036854775808", id: "-9223372036854775808" },
  { target: "ledger", json: '{"id":"9223372036854775808","type":"Ledger"}', text: "Ledger|9223372036854775808", id: null },
  { target: "ledger", json: '{"id":7,"type":"Ledger"}', text: "Ledger|07", id: null },
  { target: "guest", json: `{"id":"${GUEST}","type":"Guest"}`, text: `Guest|${GUEST}`, id: GUEST },
  { target: "guest", json: `{"id":"${GUEST.toUpperCase()}","type":"Guest"}`, text: `Guest|${GUEST.toUpperCase()}`, id: null, asText: GUEST.toUpperCase() },
  { target: "guest", json: '{"id":"not-a-uuid","type":"Guest"}', text: "Guest|not-a-uuid", id: null, asText: "not-a-uuid" },
  { target: "guest", json: '{"id":7,"type":"Guest"}', text: "Guest", id: null },
];
