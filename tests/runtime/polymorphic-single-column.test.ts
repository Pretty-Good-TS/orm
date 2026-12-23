import { DummyDriver, Kysely, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from "kysely";
import { describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { flattenScopes } from "../../src/plugins/flatten-scopes.js";
import { forwardScopes } from "../../src/plugins/forward-scopes.js";
import { lowerCompositeComparisons } from "../../src/plugins/lower-composite-comparisons.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { lowerScopes } from "../../src/plugins/lower-scopes.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import Derived from "../../src/query/Derived.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import Statements from "../helpers/statements.js";
import { expectOddReferences, expectParseIsBuild, oddRows } from "../helpers/odd-references.js";
import {
  Guest,
  Ledger,
  Room,
  Service,
  Slip,
  Stamp,
  singleColumnCases,
  singleColumnModels,
  singleColumnSeed,
} from "../helpers/single-column.js";

// `is(Target)` over a reference stored in one column
// (docs/implemented/polymorphic-narrowing.md, "Delimited and JSON layouts").

const fake = (options: ConstructorParameters<typeof FakeAdapter>[1] = {}) =>
  new FakeAdapter(singleColumnSeed(), { models: singleColumnModels, ...options });

describe("is(Target) on the delimited and json layouts, in memory", () => {
  test.each(singleColumnCases)("$name", async ({ read, expected }) => {
    expect(await read(fake())).toEqual(expected);
  });

  test("references the ORM never writes", async () => {
    const adapter = new FakeAdapter({ slips: oddRows });
    await expectOddReferences(adapter, "text");
    await expectParseIsBuild(new FakeAdapter({ slips: oddRows }, { models: singleColumnModels }), ["text", "json"], "text");
  });

  test("a json reference in a hand-seeded row may be an object, and text need not be JSON", () => {
    const parse = (stored: unknown) =>
      Derived.polymorphicId.evaluate!(
        stored,
        { layout: "json", type: "Booking::Service", idKind: "number" },
        Column.Int64.number,
        undefined,
      );
    expect(parse({ type: "Booking::Service", id: 7 })).toBe(7);
    expect(parse({ type: "Booking::Service", id: 7.5 })).toBeUndefined();
    expect(parse("{not json")).toBeUndefined();
    // 7 once rounded, and not the number that was written
    expect(parse('{"id":7.0000000000000000001,"type":"Booking::Service"}')).toBeUndefined();
  });
});

describe("the query it builds", () => {
  const parsed = (member: "text" | "json", type: string, args: object, kind: string) => ({
    derived: {
      of: { column: `${member}_ref` },
      name: "orm.polymorphic.id",
      args: { ...(member === "json" ? { layout: "json" } : { layout: "delimited", delimiter: "|" }), type, ...args },
      kind,
    },
  });
  const service = parsed("json", "Booking::Service", { idKind: "number" }, "int64");
  const isNull = (operand: object) => ({ operand, op: "isNull", value: null });
  const conditionsOf = async (where: (s: any) => any): Promise<unknown> => {
    const adapter = fake();
    await Slip.on(adapter).where(where).all();
    return json(adapter.lastSelect().conditions);
  };
  const semiJoin = {
    operand: service,
    op: "in",
    subquery: { model: "Booking::Service", table: "services", select: "id", conditions: [] },
  };

  test("some: the semi-join over the parsed id, false for another target", async () => {
    expect(await conditionsOf((s) => s.json.is(Service).some())).toEqual([
      { and: [semiJoin, { or: [{ not: isNull(service) }, isNull({ column: "json_ref" })] }] },
    ]);
  });

  test("none: the NULL of the parse is spelled out", async () => {
    expect(await conditionsOf((s) => s.json.is(Service).none())).toEqual([{ or: [isNull(service), { not: semiJoin }] }]);
  });

  test("a filter that references the enclosing row, and a scalar: the target's id against the enclosing row's parsed id", async () => {
    const link = { operand: { column: "id" }, op: "eq", outer: { table: "slips", operand: service } };
    expect(await conditionsOf((s) => s.json.is(Service).some((v: any) => v.id.eq(s.id)))).toEqual([
      {
        exists: {
          model: "Booking::Service",
          table: "services",
          conditions: [link, { operand: { column: "id" }, op: "eq", outerColumn: "id", outerTable: "slips" }],
        },
      },
    ]);
    const adapter = fake();
    await Slip.on(adapter).order((s) => s.json.is(Service).name).all();
    expect(json(adapter.lastSelect().order)).toEqual([
      {
        operand: {
          scalar: {
            model: "Booking::Service",
            table: "services",
            select: { operand: { column: "name" } },
            conditions: [link],
          },
        },
        direction: "asc",
      },
    ]);
  });

  test("a member that is not the first step is parsed on the step's own row", async () => {
    const adapter = fake();
    await Stamp.on(adapter).order((s) => s.slip.json.is(Service).name).all();
    expect(json(adapter.lastSelect().order)[0]).toMatchObject({
      operand: {
        scalar: {
          table: "services",
          conditions: [
            {
              exists: {
                table: "slips",
                conditions: [
                  { operand: service, op: "eq", outerColumn: "id", outerTable: "services" },
                  { operand: { column: "id" }, op: "eq", outerColumn: "slip_id", outerTable: "stamps" },
                ],
              },
            },
          ],
        },
      },
    });
  });

  test("the arguments say how the target's id is written", async () => {
    for (const [target, args, kind] of [
      [Room, { idKind: "string" }, "text"],
      [Ledger, { idKind: "bigint" }, "int64"],
      [Guest, { idKind: "string", dbType: "uuid" }, "text"],
    ] as const)
      for (const member of ["text", "json"] as const)
        expect(await conditionsOf((s) => s[member].is(target).none())).toMatchObject([
          { or: [isNull(parsed(member, target.modelName, args, kind)), {}] },
        ]);
  });
});

describe("plugins", () => {
  test.each([
    ["flatten-scopes", () => [flattenScopes()]],
    ["lower-scopes", () => [lowerScopes({ models: singleColumnModels })]],
    ["lower-composite-comparisons", () => [lowerCompositeComparisons()]],
    ["lower-uncorrelated-subqueries", () => [lowerUncorrelatedSubqueries()]],
  ])("%s keeps every answer", async (_name, plugins) => {
    for (const { name, read, expected } of singleColumnCases)
      expect([name, await read(fake({ plugins: plugins() }))]).toEqual([name, expected]);
  });

  test("a query sent as JSON, its scopes by name, gives every answer on the other side", async () => {
    class Client extends FakeAdapter {
      private readonly backend = fake({ plugins: [lowerScopes({ models: singleColumnModels })] });
      override async select(query: Query.Select) {
        return (await Statements.select(this.backend, json(query))) as { [column: string]: unknown }[];
      }
      override async count(query: Query.Select) {
        return await Statements.count(this.backend, json(query));
      }
    }
    for (const { name, read, expected } of singleColumnCases)
      expect([name, await read(new Client({}, { models: singleColumnModels, plugins: [forwardScopes()] }))]).toEqual([
        name,
        expected,
      ]);
  });

  test("lower-uncorrelated-subqueries splits the filter: one round trip more", async () => {
    const adapter = fake({ capabilities: { correlatedSubqueries: false }, plugins: [lowerUncorrelatedSubqueries()] });
    const rows = await Slip.on(adapter).where((s) => s.text.is(Service).some((v) => v.name.eq("Yoga"))).all();
    expect(rows.map((row) => row.id)).toEqual([3]);
    expect(adapter.selects().map((query) => query.table)).toEqual(["services", "slips"]);
  });

  test("lower-scalar-aggregates refuses its scalars by name, before any round trip", async () => {
    const adapter = fake({ capabilities: { scalarSubqueries: false }, plugins: [lowerScalarAggregates()] });
    await expect(Slip.on(adapter).where((s) => s.text.is(Service).name.eq("Yoga")).all()).rejects.toThrow(
      /lower-scalar-aggregates: a singular-path column scalar/,
    );
    await expect(Slip.on(adapter).where((s) => s.json.is(Service).notes.count().gte(2)).all()).rejects.toThrow(
      /lower-scalar-aggregates: this scalar is not the eq-routed single-level shape/,
    );
    expect(adapter.selects()).toEqual([]);
  });
});

describe("refusals, by name", () => {
  test("a target whose id a reference cannot carry", () => {
    class Moment extends Model.define("Moment", "moments", { id: Column.Instant }).base() {}
    class Pin extends Model.define("Pin", "pins", {
      id: Column.Int32,
      subjectRef: Column.PolymorphicRef.delimited(() => [Moment]),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Moment]);
          },
      )
      .base() {}
    expect(() => void Pin.on(fake()).where((p: any) => p.subject.is(Moment).some())).toThrow(
      /Moment: its id column is of kind `instant`.*delimited layout/s,
    );
  });

  test("arguments no executor knows, in a query that crossed JSON", async () => {
    const adapter = new KyselyAdapter(mysql(), { dialect: "mysql", collation: "utf8mb4_0900_ai_ci" });
    const query = (args: object): any => ({
      type: "select",
      model: "Slip",
      table: "slips",
      conditions: [
        {
          operand: { derived: { of: { column: "json_ref" }, name: "orm.polymorphic.id", args, kind: "int64" } },
          op: "isNull",
          value: null,
        },
      ],
      order: [],
      includes: [],
    });
    for (const [args, message] of [
      [{ layout: "xml", type: "T", idKind: "number" }, /the layout "xml" is not/],
      [{ layout: "delimited", type: "T", idKind: "number" }, /needs its delimiter/],
      [{ layout: "json", idKind: "number" }, /model name is missing/],
      [{ layout: "json", type: "T", idKind: "float" }, /the id kind "float" is not/],
      [{ layout: "json", type: "T", idKind: "string", dbType: "inet" }, /the id type "inet" is not/],
    ] as const) {
      await expect(adapter.select(query(args))).rejects.toThrow(message);
      // in memory such a node reads NULL
      expect(await fake().select(query(args))).toHaveLength(singleColumnSeed().slips.length);
    }
  });
});

const statements: string[] = [];
const mysql = () =>
  new Kysely<any>({
    dialect: {
      createAdapter: () => new MysqlAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (db) => new MysqlIntrospector(db),
      createQueryCompiler: () => new MysqlQueryCompiler(),
    },
    log: (event) => void statements.push(event.query.sql),
  });

describe("the MySQL statement (its text only: no MySQL runs here)", () => {
  const compiled = async (where: (s: any) => any): Promise<string> => {
    statements.length = 0;
    await Slip.on(new KyselyAdapter(mysql(), { dialect: "mysql", collation: "utf8mb4_0900_ai_ci" })).where(where).all();
    return statements[0]!;
  };

  test("the delimited layout", async () => {
    expect(await compiled((s) => s.text.is(Service).name.eq("Yoga"))).toBe(
      "select * from `slips` where (select `name` as `value` from `services` where `id` = case when convert(left(`slips`.`text_ref`, 17) using utf8mb4) collate utf8mb4_0900_bin = ? and regexp_like(substring(`slips`.`text_ref`, 18), ?, 'c') then case when cast(substring(`slips`.`text_ref`, 18) as signed) between -9007199254740991 and 9007199254740991 then cast(substring(`slips`.`text_ref`, 18) as signed) end end) = ?",
    );
    expect(await compiled((s) => s.text.is(Ledger).name.eq("Odd"))).toBe(
      "select * from `slips` where (select `name` as `value` from `ledgers` where `id` = case when convert(left(`slips`.`text_ref`, 7) using utf8mb4) collate utf8mb4_0900_bin = ? and regexp_like(substring(`slips`.`text_ref`, 8), ?, 'c') then case when cast(substring(`slips`.`text_ref`, 8) as decimal(20, 0)) between -9223372036854775808 and 9223372036854775807 then cast(substring(`slips`.`text_ref`, 8) as signed) end end) = ?",
    );
    expect(await compiled((s) => s.text.is(Guest).name.eq("Ada"))).toBe(
      "select * from `slips` where (select `name` as `value` from `guests` where `id` = case when convert(left(`slips`.`text_ref`, 6) using utf8mb4) collate utf8mb4_0900_bin = ? then substring(`slips`.`text_ref`, 7) end) = ?",
    );
  });

  test("the json layout", async () => {
    expect(await compiled((s) => s.json.is(Service).name.eq("Yoga"))).toBe(
      "select * from `slips` where (select `name` as `value` from `services` where `id` = case when json_type(`slips`.`json_ref`) = 'OBJECT' and json_length(`slips`.`json_ref`) = 2 and json_type(json_extract(`slips`.`json_ref`, '$.type')) = 'STRING' and convert(json_unquote(json_extract(`slips`.`json_ref`, '$.type')) using utf8mb4) collate utf8mb4_0900_bin = ? and json_type(json_extract(`slips`.`json_ref`, '$.id')) in ('INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL') then case when abs(cast(json_extract(`slips`.`json_ref`, '$.id') as double)) <= 9007199254740991 and floor(cast(json_extract(`slips`.`json_ref`, '$.id') as double)) = cast(json_extract(`slips`.`json_ref`, '$.id') as double) then cast(cast(json_extract(`slips`.`json_ref`, '$.id') as double) as signed) end end) = ?",
    );
    expect(await compiled((s) => s.json.is(Room).name.eq("Seven"))).toBe(
      "select * from `slips` where (select `name` as `value` from `rooms` where `id` = case when json_type(`slips`.`json_ref`) = 'OBJECT' and json_length(`slips`.`json_ref`) = 2 and json_type(json_extract(`slips`.`json_ref`, '$.type')) = 'STRING' and convert(json_unquote(json_extract(`slips`.`json_ref`, '$.type')) using utf8mb4) collate utf8mb4_0900_bin = ? and json_type(json_extract(`slips`.`json_ref`, '$.id')) in ('STRING') then json_unquote(json_extract(`slips`.`json_ref`, '$.id')) end) = ?",
    );
  });
});
