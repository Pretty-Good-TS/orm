import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { User, seed } from "../helpers/models.js";

describe("column metadata", () => {
  test("combinators stack and read back through Column.info", () => {
    const column = Column.Int32.pipe(
      Column.primaryKey,
      Column.generated,
      Column.defaultTo(0),
      Column.dbType("bigserial"),
    );
    // the generic kind stays; dbType is the author's physical override
    expect(Column.info(column)).toEqual({
      primaryKey: true,
      generated: true,
      default: 0,
      kind: "int32",
      dbType: "bigserial",
    });
    // a plain column carries only its logical kind, no physical name
    expect(Column.info(Column.String)).toEqual({ kind: "text" });
  });

  test("every constructor tags its logical kind, no physical SQL names", () => {
    expect(Column.info(Column.String).kind).toBe("text");
    expect(Column.info(Column.Boolean).kind).toBe("boolean");
    expect(Column.info(Column.Int16).kind).toBe("int16");
    expect(Column.info(Column.Int32).kind).toBe("int32");
    expect(Column.info(Column.Int64.number).kind).toBe("int64");
    expect(Column.info(Column.Int64.bigint).kind).toBe("int64");
    expect(Column.info(Column.Float32).kind).toBe("float32");
    expect(Column.info(Column.Float64).kind).toBe("float64");
    expect(Column.info(Column.Instant).kind).toBe("instant");
    expect(Column.info(Column.PlainDateTime).kind).toBe("plainDateTime");
    expect(Column.info(Column.PlainDate).kind).toBe("plainDate");
    expect(Column.info(Column.PlainTime).kind).toBe("plainTime");
    // no built-in carries a dbType: physical names are the dialect's job
    for (const column of [
      Column.String,
      Column.Int32,
      Column.Instant,
      Column.Numeric(12, 2),
    ])
      expect(Column.info(column).dbType).toBeUndefined();
    // numeric carries precision/scale as data for DDL, not a SQL string
    expect(Column.info(Column.Numeric()).kind).toBe("numeric");
    expect(Column.info(Column.Numeric(12)).numeric).toEqual({ precision: 12 });
    expect(Column.info(Column.Numeric(12, 2)).numeric).toEqual({
      precision: 12,
      scale: 2,
    });
    // Literal derives kind where unambiguous (strings, booleans)
    expect(Column.info(Column.Literal("a", "b")).kind).toBe("text");
    expect(Column.info(Column.Literal(true, false)).kind).toBe("boolean");
    // integer and mixed unions leave it unset — width is undetermined
    expect(Column.info(Column.Literal(1, 2)).kind).toBeUndefined();
    expect(Column.info(Column.Literal("a", 1)).kind).toBeUndefined();
  });

  test("Model.columns enumerates props, db names, and metadata", () => {
    class Device extends Model.define("Device", "devices", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      serialNumber: Column.String.pipe(Column.dbType("uuid")),
      status: Column.Literal("ok", "retired").pipe(Column.defaultTo("ok")),
    }).base() {}
    expect(Model.columns(Device)).toEqual([
      {
        name: "id",
        column: "id",
        primaryKey: true,
        generated: true,
        kind: "int32",
        tags: ["Device.id"],
      },
      {
        name: "serialNumber",
        column: "serial_number",
        kind: "text",
        dbType: "uuid",
      },
      {
        name: "status",
        column: "status",
        default: "ok",
        kind: "text",
        literals: ["ok", "retired"],
      },
    ]);
  });

  test("the author's own metadata rides one reserved key, and stacks", () => {
    const column = Column.String.pipe(
      Column.meta({ label: "Email" }),
      Column.dbType("citext"),
      // a second pipe merges rather than replacing the bag
      Column.meta({ expose: true }),
    );
    expect(Column.info(column)).toEqual({
      kind: "text",
      dbType: "citext",
      meta: { label: "Email", expose: true },
    });
    // a later key wins
    expect(
      Column.info(column.pipe(Column.meta({ label: "Address" }))).meta,
    ).toEqual({ label: "Address", expose: true });
    // absent unless declared — never an empty object
    expect(Column.info(Column.String).meta).toBeUndefined();
    // core reads no key of it: effect's own annotation vocabulary stays out
    expect(Column.info(Column.String.annotate({ title: "Email" })).meta).toBeUndefined();
  });

  test("metadata is inert: annotated columns decode and query identically", async () => {
    const adapter = new FakeAdapter(seed());
    // User.id carries primaryKey + generated (tests/helpers/models.ts)
    const users = await User.on(adapter).all();
    expect(users.map((u) => u.id)).toEqual([1, 2]);
    expect(Model.columns(User).find((c) => c.name === "id")).toEqual({
      name: "id",
      column: "id",
      primaryKey: true,
      generated: true,
      kind: "int32",
      tags: ["User.id"],
    });
    // User.email carries app metadata; it changes nothing about decoding
    expect(users.map((u) => u.email)).toEqual(["a@x.com", "b@x.com"]);
    expect(Model.columns(User).find((c) => c.name === "email")?.meta).toEqual({
      label: "Email",
      expose: true,
    });
  });

  test("the primary-key gate: only `id` may carry the annotation, and only once", () => {
    expect(() =>
      Model.define("BadPk", "bad_pks", {
        id: Column.Int32,
        uuid: Column.String.pipe(Column.primaryKey),
      }),
    ).toThrow(/marks "uuid" as the primary key.*fixes identity to the "id"/s);
    expect(() =>
      Model.define("CompositePk", "composite_pks", {
        id: Column.Int32.pipe(Column.primaryKey),
        tenantId: Column.Int32.pipe(Column.primaryKey),
      }),
    ).toThrow(/composite primary key \[id, tenantId\]/);
    // on `id` it is a valid (self-documenting) declaration
    expect(() =>
      Model.define("GoodPk", "good_pks", {
        id: Column.Int32.pipe(Column.primaryKey),
      }),
    ).not.toThrow();
  });

  test("meta sees through Nullable, the wrapper's own annotations winning", () => {
    // outermost pipes still read normally
    const outer = Column.Nullable(Column.Instant).pipe(
      Column.defaultTo(null),
      Column.dbType("timestamptz(3)"),
    );
    expect(Column.info(outer)).toEqual({
      default: null,
      kind: "instant",
      dbType: "timestamptz(3)",
    });
    // the wrapped member's annotations surface (constructor kinds live
    // there; a temporal column is a codec and carries no `encode`)
    expect(Column.info(Column.Nullable(Column.Instant))).toEqual({
      kind: "instant",
    });
    const buried = Column.Nullable(Column.Instant.pipe(Column.dbType("timestamptz(3)")));
    expect(Column.info(buried)).toEqual({
      kind: "instant",
      dbType: "timestamptz(3)",
    });
    // wrapper beats member key-by-key
    const both = Column.Nullable(
      Column.Instant.pipe(Column.dbType("inner"), Column.defaultTo(null)),
    ).pipe(Column.dbType("outer"));
    expect(Column.info(both)).toEqual({
      default: null,
      kind: "instant",
      dbType: "outer",
    });
  });
});

describe("identity tags", () => {
  class TagUser extends Model.define("TagUser", "tag_users", { id: Column.Int32 }).base() {}
  class Legacy extends Model.define("Legacy", "legacies", { id: Column.Int32 }).base() {}

  test("Column.tag takes a thunk of the class, reads back through info, and stacks", () => {
    const fk = Column.Int32.pipe(Column.tag(() => TagUser));
    expect(Column.info(fk).tags).toEqual(["TagUser.id"]);
    const double = fk.pipe(Column.tag(() => Legacy));
    expect(Column.info(double).tags).toEqual(["TagUser.id", "Legacy.id"]);
    // nullable fks tag the inner schema; info reads through the wrapper
    const nullable = Column.Nullable(Column.Int32.pipe(Column.tag(() => TagUser)));
    expect(Column.info(nullable).tags).toEqual(["TagUser.id"]);
    // a plain brand is not a tag surface: Schema.brand is the escape
    expect(() => (Column.tag as any)("User.id")).toThrow(/Column\.tag takes a thunk of the model class/);
  });

  test("the thunk is read lazily: a class declared later in the module still tags", () => {
    class Early extends Model.define("Early", "earlies", {
      id: Column.Int32,
      lateId: Column.Int32.pipe(Column.tag(() => Late)),
    }).base() {}
    class Late extends Model.define("Late", "lates", { id: Column.Int32 }).base() {}
    expect(Model.columns(Early).find((c) => c.name === "lateId")?.tags).toEqual(["Late.id"]);
  });

  test("a code-split thunk is omitted until it settles, and the fk check skips it rather than guessing", async () => {
    let settle: (cls: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => (settle = resolve));
    class Split extends Model.define("Split", "splits", {
      id: Column.Int32,
      userId: Column.Int32.pipe(Column.tag((() => pending) as unknown as () => typeof TagUser)),
    }).base() {
      user = Association.belongsTo(TagUser);
    }
    expect(Model.columns(Split).find((c) => c.name === "userId")?.tags).toBeUndefined();
    // the key is absent, not present with undefined, until a tag resolves
    expect("tags" in Model.columns(Split).find((c) => c.name === "userId")!).toBe(false);
    expect("tags" in Model.columns(Split).find((c) => c.name === "id")!).toBe(true);
    settle(Legacy);
    await pending;
    expect(Model.columns(Split).find((c) => c.name === "userId")?.tags).toEqual(["Legacy.id"]);
  });

  test("a thunk that yields something that is not a model class is refused by name on read", () => {
    const bad = Column.Int32.pipe(Column.tag((() => 42) as unknown as () => typeof TagUser));
    expect(() => Column.info(bad).tags).toThrow(
      /Column\.tag: the thunk returned something that is not a model class/,
    );
  });

  test("a split import that fails is refused by name on the next read, never an unhandled rejection", async () => {
    let fail: (error: Error) => void = () => {};
    const pending = new Promise<unknown>((_resolve, reject) => (fail = reject));
    const broken = Column.Int32.pipe(Column.tag((() => pending) as unknown as () => typeof TagUser));
    expect(Column.info(broken).tags).toBeUndefined();
    fail(new Error("no such module"));
    await pending.catch(() => undefined);
    expect(() => Column.info(broken).tags).toThrow(/Column\.tag: the target import failed: no such module/);
  });

  test("Model.self tags with the model's own id tag, inside Nullable too", () => {
    class Node extends Model.define("Node", "nodes", {
      id: Column.Int32,
      parentId: Column.Nullable(Column.Int32.pipe(Column.tag(Model.self))),
      rootId: Column.Int32.pipe(Column.tag(Model.self)),
    }).base() {
      parent = Association.belongsTo(Node, { foreignKey: () => this.parentId });
    }
    const columns = Model.columns(Node);
    expect(columns.find((c) => c.name === "parentId")?.tags).toEqual(["Node.id"]);
    expect(columns.find((c) => c.name === "rootId")?.tags).toEqual(["Node.id"]);
    expect(columns.find((c) => c.name === "parentId")?.kind).toBe("int32");
  });

  test("define tags the id column automatically", () => {
    class Widget extends Model.define("Widget", "widgets", {
      id: Column.Int32.pipe(Column.primaryKey),
    }).base() {}
    expect(Model.columns(Widget).find((c) => c.name === "id")?.tags).toEqual(["Widget.id"]);
    // a redundant self tag on id is not doubled
    class Gizmo extends Model.define("Gizmo", "gizmos", {
      id: Column.Int32.pipe(Column.tag(Model.self)),
    }).base() {}
    expect(Model.columns(Gizmo).find((c) => c.name === "id")?.tags).toEqual(["Gizmo.id"]);
    // a different manual tag intersects with the automatic one (brands
    // report first, then the thunk tags)
    class Import extends Model.define("Import", "imports", { id: Column.Int32 }).base() {}
    class LegacyId extends Model.define("LegacyId", "legacy_ids", {
      id: Column.Int32.pipe(Column.tag(() => Import)),
    }).base() {}
    expect(Model.columns(LegacyId).find((c) => c.name === "id")?.tags).toEqual(["LegacyId.id", "Import.id"]);
  });

  test("a wrong or stale fk tag is refused at first reflection", () => {
    class Team extends Model.define("Team", "teams", { id: Column.Int32 }).base() {}
    class Player extends Model.define("Player", "players", {
      id: Column.Int32,
      teamId: Column.Int32.pipe(Column.tag(() => TagUser)),
    }).base() {
      team = Association.belongsTo(Team);
    }
    expect(() => Model.columns(Player)).toThrow(
      /"team" on Player: foreign-key column "team_id" on Player is tagged \[TagUser\.id\].*\[Team\.id\]/s,
    );
    // the has side checks the fk on the target table against the owner's id
    class Kennel extends Model.define("Kennel", "kennels", { id: Column.Int32 }).base() {
      dogs = Association.hasMany(Dog);
    }
    class Dog extends Model.define("Dog", "dogs", {
      id: Column.Int32,
      kennelId: Column.Int32.pipe(Column.tag(() => Team)),
    }).base() {}
    expect(() => Model.columns(Kennel)).toThrow(
      /"dogs" on Kennel: foreign-key column "kennel_id" on Dog is tagged \[Team\.id\].*\[Kennel\.id\]/s,
    );
    // matching and absent tags pass
    class Owner extends Model.define("Owner", "owners", { id: Column.Int32 }).base() {
      pets = Association.hasMany(Pet);
    }
    class Pet extends Model.define("Pet", "pets", {
      id: Column.Int32,
      ownerId: Column.Int32.pipe(Column.tag(() => Owner)),
      breederId: Column.Int32,
    }).base() {
      owner = Association.belongsTo(Owner);
    }
    expect(() => Model.columns(Pet)).not.toThrow();
    expect(() => Model.columns(Owner)).not.toThrow();
  });
});

describe("explicit numeric representations", () => {
  test("Int64.number decodes driver text and refuses beyond 2^53", async () => {
    class Ledger extends Model.define("Ledger", "ledgers", {
      id: Column.Int32,
      balance: Column.Int64.number,
    }).base() {}
    // pg returns bigint columns as text; numbers and bigints also decode
    const adapter = new FakeAdapter({
      ledgers: [
        { id: 1, balance: "9007199254740991" },
        { id: 2, balance: 42 },
        { id: 3, balance: BigInt(7) },
      ],
    });
    const rows = await Ledger.on(adapter).all();
    expect(rows.map((r) => r.balance)).toEqual([9007199254740991, 42, 7]);

    const over = new FakeAdapter({
      ledgers: [{ id: 1, balance: "9007199254740993" }],
    });
    await expect(Ledger.on(over).all()).rejects.toThrow(
      /Int64\.number holds only safe integers.*Column\.Int64\.bigint/s,
    );
    const rounded = new FakeAdapter({ ledgers: [{ id: 1, balance: 1.5 }] });
    await expect(Ledger.on(rounded).all()).rejects.toThrow(
      /Int64\.number holds only safe integers/,
    );
  });

  test("Int64.bigint decodes the full 64-bit range", async () => {
    class Counter extends Model.define("Counter", "counters", {
      id: Column.Int32,
      value: Column.Int64.bigint,
    }).base() {}
    const adapter = new FakeAdapter({
      counters: [
        { id: 1, value: "9223372036854775807" },
        { id: 2, value: 42 },
        { id: 3, value: BigInt("-9223372036854775808") },
      ],
    });
    const rows = await Counter.on(adapter).all();
    expect(rows.map((r) => r.value)).toEqual([
      BigInt("9223372036854775807"),
      BigInt(42),
      BigInt("-9223372036854775808"),
    ]);
    const fractional = new FakeAdapter({ counters: [{ id: 1, value: 1.5 }] });
    await expect(Counter.on(fractional).all()).rejects.toThrow(
      /Int64\.bigint holds integers/,
    );
  });

  test("Numeric decodes to string, refusing numbers", async () => {
    class Price extends Model.define("Price", "prices", {
      id: Column.Int32,
      amount: Column.Numeric(12, 2),
    }).base() {}
    const adapter = new FakeAdapter({ prices: [{ id: 1, amount: "19.99" }] });
    const [price] = await Price.on(adapter).all();
    expect(price!.amount).toBe("19.99");
    // a JS number input would lie about precision: refused, not stringified
    const lying = new FakeAdapter({ prices: [{ id: 1, amount: 19.99 }] });
    await expect(Price.on(lying).all()).rejects.toThrow();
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
      { operand: { column: "id" }, op: "eq", value: 1 },
    ]);
  });
});

describe("Column.declarationOrder", () => {
  test("Literal records its literals; declarationOrder marks the order", () => {
    expect(Column.info(Column.Literal("urgent", "normal", "low")).literals).toEqual([
      "urgent",
      "normal",
      "low",
    ]);
    const ordered = Column.Literal("urgent", "normal", "low").pipe(Column.declarationOrder);
    expect(Column.info(ordered)).toMatchObject({
      kind: "text",
      literals: ["urgent", "normal", "low"],
      order: "declaration",
    });
    // through Nullable, like every other declaration
    expect(Column.info(Column.Nullable(ordered)).order).toBe("declaration");
  });

  test("refuses a non-literal column, and a literal union with no declared kind", () => {
    expect(() => Column.String.pipe(Column.declarationOrder)).toThrow(
      /declarationOrder applies to Column\.Literal columns/,
    );
    expect(() => Column.Literal(1, 2, 3).pipe(Column.declarationOrder)).toThrow(
      /integer literal union has no declared kind/,
    );
  });
});

describe("Column.ofKind", () => {
  test("names the canonical column of every kind", () => {
    const kinds: Column.Kind[] = [
      "int16", "int32", "int64", "float32", "float64", "numeric", "text", "boolean",
      "instant", "plainDateTime", "plainDate", "plainTime", "duration", "json",
    ];
    for (const kind of kinds) expect(Column.info(Column.ofKind(kind)).kind).toBe(kind);
    // int64 is the number reading: what count and sum decode through
    expect(Column.decode(Column.ofKind("int64"), "42")).toBe(42);
    // one canonical column per kind, never a fresh schema per call
    expect(Column.ofKind("json")).toBe(Column.ofKind("json"));
    expect(Column.ofKind("numeric")).toBe(Column.ofKind("numeric"));
  });
});

describe("Column.compare on numeric text", () => {
  test("zero orders by value whatever its scale", () => {
    expect(Column.compare("numeric", "0", "0.5")).toBe(-1);
    expect(Column.compare("numeric", "0", "0.0")).toBe(0);
    expect(Column.compare("numeric", "0.00", "0")).toBe(0);
    expect(Column.compare("numeric", "-0.5", "0")).toBe(-1);
    expect(Column.compare("numeric", "1.5", "1.50")).toBe(0);
  });
});
