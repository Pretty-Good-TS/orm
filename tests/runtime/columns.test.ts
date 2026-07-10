import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { User, seed } from "../helpers/models.js";

describe("column metadata", () => {
  test("combinators stack and read back through Column.meta", () => {
    const column = Column.Number.pipe(
      Column.primaryKey,
      Column.generated,
      Column.defaultTo(0),
      Column.dbType("bigint"),
    );
    expect(Column.meta(column)).toEqual({
      primaryKey: true,
      generated: true,
      default: 0,
      dbType: "bigint",
    });
    // a plain column carries nothing
    expect(Column.meta(Column.String)).toEqual({});
  });

  test("Model.columns enumerates props, db names, and metadata", () => {
    class Device extends Model.define("Device", "devices", {
      id: Column.Number.pipe(Column.primaryKey, Column.generated),
      serialNumber: Column.String.pipe(Column.dbType("uuid")),
      status: Column.Literal("ok", "retired").pipe(Column.defaultTo("ok")),
    }).base() {}
    expect(Model.columns(Device)).toEqual([
      {
        name: "id",
        column: "id",
        meta: { primaryKey: true, generated: true },
      },
      { name: "serialNumber", column: "serial_number", meta: { dbType: "uuid" } },
      { name: "status", column: "status", meta: { default: "ok" } },
    ]);
  });

  test("metadata is inert: annotated columns decode and query identically", async () => {
    const adapter = new FakeAdapter(seed());
    // User.id carries primaryKey + generated (tests/helpers/models.ts)
    const users = await User.on(adapter).all();
    expect(users.map((u) => u.id)).toEqual([1, 2]);
    expect(Model.columns(User).find((c) => c.name === "id")?.meta).toEqual({
      primaryKey: true,
      generated: true,
    });
  });

  test("the primary-key gate: only `id` may carry the annotation, and only once", () => {
    expect(() =>
      Model.define("BadPk", "bad_pks", {
        id: Column.Number,
        uuid: Column.String.pipe(Column.primaryKey),
      }),
    ).toThrow(/marks "uuid" as the primary key.*fixes identity to the "id"/s);
    expect(() =>
      Model.define("CompositePk", "composite_pks", {
        id: Column.Number.pipe(Column.primaryKey),
        tenantId: Column.Number.pipe(Column.primaryKey),
      }),
    ).toThrow(/composite primary key \[id, tenantId\]/);
    // on `id` it is a valid (self-documenting) declaration
    expect(() =>
      Model.define("GoodPk", "good_pks", {
        id: Column.Number.pipe(Column.primaryKey),
      }),
    ).not.toThrow();
  });

  test("metadata applied outermost survives Nullable wrapping", () => {
    const column = Column.Nullable(Column.Instant).pipe(
      Column.defaultTo(null),
      Column.dbType("timestamptz"),
    );
    expect(Column.meta(column)).toEqual({
      default: null,
      dbType: "timestamptz",
    });
    // piped INSIDE the wrapper it is invisible at the top — the documented
    // boundary (annotations read from the top schema node)
    const buried = Column.Nullable(Column.Instant.pipe(Column.dbType("timestamptz")));
    expect(Column.meta(buried)).toEqual({});
  });
});

describe("column metadata stays out of the wire and the matcher", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("conditions and rows are untouched by annotations", async () => {
    await User.on(adapter).where({ id: 1 }).all();
    expect(adapter.lastSelect().conditions).toEqual([
      { column: "id", op: "eq", value: 1 },
    ]);
  });
});
