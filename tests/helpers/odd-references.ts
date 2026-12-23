import { expect } from "vitest";
import Polymorphic from "../../src/query/Polymorphic.js";
import type Query from "../../src/query/Query.js";
import Reflect_ from "../../src/model/Reflect.js";
import { Guest, Ledger, Service, Slip, oddJson, oddOthers, oddText } from "./single-column.js";

const memberOf = (member: "text" | "json"): any => Reflect_.of(Slip).associations.get(member);

// References the ORM never writes, read by `orm.polymorphic.id` on one
// executor. The rows are Slips, numbered as they are listed here.

type Executor = { select(query: Query.Select): PromiseLike<readonly { readonly [key: string]: unknown }[]> };

export const oddRows = [
  ...oddJson.map(({ stored }) => ({ text_ref: null, json_ref: stored })),
  ...oddText.map(({ stored }) => ({ text_ref: stored, json_ref: null })),
  ...oddOthers.map(({ text, json }) => ({ text_ref: text, json_ref: json })),
].map((row, index) => ({ id: index + 1, ...row }));

const targets = { service: Service, ledger: Ledger, guest: Guest };

const select = (member: "text" | "json", target: any): Query.Select => ({
  type: "select",
  model: "Slip",
  table: "slips",
  conditions: [],
  order: [{ operand: { column: "id" }, direction: "asc" }],
  includes: [],
  projection: {
    distinct: false,
    entries: [
      {
        key: "id",
        value: Reflect_.narrowedRouting(Slip, member, memberOf(member), target).reference,
      },
    ],
  },
});

/** What the executor reads for each row as a reference to `target`. */
const read = async (executor: Executor, member: "text" | "json", target: any): Promise<unknown[]> =>
  (await executor.select(JSON.parse(JSON.stringify(select(member, target))) as Query.Select)).map((row) => {
    const value = Object.values(row)[0] ?? null;
    return value === null ? null : String(value);
  });

/** The rows whose stored reference equals the one the ORM would write for
 * `id`, in the executor's own equality. */
const equalToBuilt = async (executor: Executor, member: "text" | "json", target: any, id: unknown) => {
  const ref = Reflect_.polymorphicRef(Slip, member, memberOf(member));
  if (ref.layout === "columns") throw new Error("not a single column");
  const query = select(member, target);
  const { projection: _all, ...whole } = query;
  const rows = await executor.select({
    ...whole,
    conditions: [
      { operand: { column: ref.column }, op: "eq", value: Polymorphic.refValue(ref, target.modelName, id) },
    ],
  });
  return rows.map((row) => row["id"]);
};

/** Each odd value parses to the id listed beside it. `uuids` says how the
 * executor keeps a uuid. */
export const expectOddReferences = async (executor: Executor, uuids: "uuid" | "text"): Promise<void> => {
  const listed = (id: number | null) => (id === null ? null : String(id));
  const service = { json: await read(executor, "json", Service), text: await read(executor, "text", Service) };
  const texts = oddJson.length;
  const others = texts + oddText.length;
  expect(service.json.slice(0, texts)).toEqual(oddJson.map(({ id }) => listed(id)));
  expect(service.text.slice(texts, others)).toEqual(oddText.map(({ id }) => listed(id)));
  for (const target of ["service", "ledger", "guest"] as const)
    for (const member of ["json", "text"] as const) {
      const found = (await read(executor, member, targets[target])).slice(others);
      expect([target, member, found]).toEqual([
        target,
        member,
        oddOthers.map((odd) => (odd.target !== target ? null : uuids === "text" ? (odd.asText ?? odd.id) : odd.id)),
      ]);
    }
};

/** The parse gives an id exactly where the stored value equals the
 * reference built from that id. */
export const expectParseIsBuild = async (
  executor: Executor,
  members: readonly ("text" | "json")[],
  uuids: "uuid" | "text",
): Promise<void> => {
  const guest = "0b8f7a52-6c1d-4e0f-9a3b-5d2c8e7f6a10";
  for (const member of members)
    for (const [target, ids] of [
      [Service, [7, 0, -7, 9007199254740991]],
      [Ledger, [9223372036854775807n, -9223372036854775808n, 7n]],
      [Guest, uuids === "text" ? [guest, guest.toUpperCase()] : [guest]],
    ] as const) {
      const parsed = await read(executor, member, target);
      for (const id of ids)
        expect([member, String(id), await equalToBuilt(executor, member, target, id)]).toEqual([
          member,
          String(id),
          parsed.flatMap((value, index) => (value === String(id) ? [index + 1] : [])),
        ]);
    }
};

/** Rows Postgres cannot hold: a uuid kept in uppercase, and JSON numbers
 * whose exponent is past a double. */
export const unusualIds = () => {
  const id = "0B8F7A52-6C1D-4E0F-9A3B-5D2C8E7F6A10";
  return {
    guests: [{ id, name: "Ada" }],
    slips: [
      { id: 1, text_ref: `Guest|${id}`, json_ref: JSON.stringify({ id, type: "Guest" }) },
      { id: 2, text_ref: null, json_ref: '{"id":1e999999999,"type":"Booking::Service"}' },
    ],
  };
};
export const expectUnusualIds = async (adapter: any): Promise<void> => {
  const slips = Slip.on(adapter);
  for (const member of ["text", "json"] as const) {
    expect(await slips.where((s) => s[member].is(Guest).some()).pluck((s) => s.id)).toEqual([1]);
    expect(await slips.where((s) => s[member].is(Guest).none()).pluck((s) => s.id)).toEqual([2]);
    expect(await slips.order((s) => s.id).pluck((s) => s[member].is(Guest).name)).toEqual(["Ada", null]);
  }
  expect(await slips.where((s) => s.json.is(Service).none()).order((s) => s.id).pluck((s) => s.id)).toEqual([1, 2]);
};
