import { Schema } from "effect";
import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Reflect_ from "../../src/model/Reflect.js";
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
      retiredAt: Column.Nullable(Column.Instant),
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
      // nullable only when declared Column.Nullable (SQL NULL); absent otherwise
      {
        name: "retiredAt",
        column: "retired_at",
        nullable: true,
        kind: "instant",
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
      nullable: true,
      default: null,
      kind: "instant",
      dbType: "timestamptz(3)",
    });
    // the wrapped member's annotations surface (constructor kinds live
    // there; a temporal column is a codec and carries no `encode`)
    expect(Column.info(Column.Nullable(Column.Instant))).toEqual({
      nullable: true,
      kind: "instant",
    });
    const buried = Column.Nullable(Column.Instant.pipe(Column.dbType("timestamptz(3)")));
    expect(Column.info(buried)).toEqual({
      nullable: true,
      kind: "instant",
      dbType: "timestamptz(3)",
    });
    // wrapper beats member key-by-key
    const both = Column.Nullable(
      Column.Instant.pipe(Column.dbType("inner"), Column.defaultTo(null)),
    ).pipe(Column.dbType("outer"));
    expect(Column.info(both)).toEqual({
      nullable: true,
      default: null,
      kind: "instant",
      dbType: "outer",
    });
  });
});

describe("identity tags", () => {
  class TagUser extends Model.define("TagUser", "tag_users", { id: Column.Int32 }).base() {}
  class Legacy extends Model.define("Legacy", "legacies", { id: Column.Int32 }).base() {}

  test("Column.foreignKey takes a thunk of the class, reads back through info, and stacks", () => {
    const fk = Column.Int32.pipe(Column.foreignKey(() => TagUser));
    expect(Column.info(fk).tags).toEqual(["TagUser.id"]);
    const double = fk.pipe(Column.foreignKey(() => Legacy));
    expect(Column.info(double).tags).toEqual(["TagUser.id", "Legacy.id"]);
    // nullable fks tag the inner schema; info reads through the wrapper
    const nullable = Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => TagUser)));
    expect(Column.info(nullable).tags).toEqual(["TagUser.id"]);
    // a plain brand is not a tag surface: Schema.brand is the escape
    expect(() => (Column.foreignKey as any)("User.id")).toThrow(/Column\.foreignKey takes a thunk of the model class/);
  });

  test("the thunk is read lazily: a class declared later in the module still tags", () => {
    class Early extends Model.define("Early", "earlies", {
      id: Column.Int32,
      lateId: Column.Int32.pipe(Column.foreignKey(() => Late)),
    }).base() {}
    class Late extends Model.define("Late", "lates", { id: Column.Int32 }).base() {}
    expect(Model.columns(Early).find((c) => c.name === "lateId")?.tags).toEqual(["Late.id"]);
  });

  test("the list form tags with every target, one brand, resolved lazily like the single form", () => {
    const list = Column.Int32.pipe(Column.foreignKey(() => [TagUser, Legacy]));
    expect(list.ast._tag).not.toBe("Union");
    expect(Column.info(list).tags).toEqual(["TagUser.id", "Legacy.id"]);
    expect(Column.info(Column.Nullable(list)).tags).toEqual(["TagUser.id", "Legacy.id"]);
    expect(Column.info(list)).toMatchObject({ kind: "int32" });
    // a class in its TDZ at define time is retried on the next read
    class Early extends Model.define("Early", "earlies", {
      id: Column.Int32,
      lateId: Column.Int32.pipe(Column.foreignKey(() => [Late, TagUser])),
    }).base() {}
    class Late extends Model.define("Late", "lates", { id: Column.Int32 }).base() {}
    expect(Model.columns(Early).find((c) => c.name === "lateId")?.tags).toEqual(["Late.id", "TagUser.id"]);
    // Model.self in the list is the model's own tag once defined, inside Nullable too
    class Node extends Model.define("Node", "nodes", {
      id: Column.Int32,
      parentId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => [Model.self, TagUser]))),
      rootId: Column.Int32.pipe(Column.foreignKey(() => [TagUser, Model.self])),
    }).base() {}
    expect(Model.columns(Node).find((c) => c.name === "parentId")?.tags).toEqual(["Node.id", "TagUser.id"]);
    expect(Model.columns(Node).find((c) => c.name === "rootId")?.tags).toEqual(["TagUser.id", "Node.id"]);
  });

  test("Model.self on a column no model owns is refused by name on every tags read; owned, it reports the owner's tag", async () => {
    const refusal = /Column\.foreignKey: Model\.self names the model that owns the column; declare the column inside Model\.define, or name the class/;
    const single = Column.Int32.pipe(Column.foreignKey(Model.self));
    const list = Column.Int32.pipe(Column.foreignKey(() => [Model.self, TagUser]));
    for (const column of [single, list, Column.Nullable(single), Column.Nullable(list)]) {
      // tags is a lazy getter: the rest of the declaration still reads
      expect(Column.info(column)).toMatchObject({ kind: "int32" });
      expect(() => Column.info(column).tags).toThrow(refusal);
      expect(() => Column.peekTags(column)).toThrow(refusal);
      await expect(Column.settledTags(column)).rejects.toThrow(refusal);
    }
    class Node extends Model.define("Node", "nodes", { id: Column.Int32, single, list }).base() {}
    const columns = Model.columns(Node);
    expect(columns.find((c) => c.name === "single")?.tags).toEqual(["Node.id"]);
    expect(columns.find((c) => c.name === "list")?.tags).toEqual(["Node.id", "TagUser.id"]);
  });

  test("peekTags answers undefined while a list element is pending or still in its TDZ, and settledTags waits", async () => {
    const early = Column.Int32.pipe(Column.foreignKey(() => [Late, TagUser]));
    expect(Column.peekTags(early)).toBeUndefined();
    class Late extends Model.define("Late", "lates", { id: Column.Int32 }).base() {}
    expect(Column.peekTags(early)).toEqual(["Late.id", "TagUser.id"]);
    let settle: (cls: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => (settle = resolve));
    const split = Column.Int32.pipe(
      Column.foreignKey((() => [TagUser, pending]) as unknown as () => readonly [typeof TagUser, typeof Legacy]),
    );
    expect(Column.peekTags(split)).toBeUndefined();
    const settled = Column.settledTags(split);
    settle(Legacy);
    expect(await settled).toEqual(["TagUser.id", "Legacy.id"]);
    expect(Column.peekTags(split)).toEqual(["TagUser.id", "Legacy.id"]);
  });

  test("a target listed twice is refused by name at resolution", () => {
    const twice = Column.Int32.pipe(Column.foreignKey(() => [TagUser, Legacy, TagUser]));
    expect(() => Column.info(twice).tags).toThrow(
      /Column\.foreignKey: the targets list names TagUser twice; list each target once/,
    );
    expect(() => {
      class Twice extends Model.define("Twice", "twices", {
        id: Column.Int32,
        parentId: Column.Int32.pipe(Column.foreignKey(() => [Model.self, Model.self])),
      }).base() {}
      return Model.columns(Twice);
    }).toThrow(/Column\.foreignKey: the targets list names Twice twice; list each target once/);
  });

  test("a split element of a list is omitted until it settles; the rest report", async () => {
    let settle: (cls: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => (settle = resolve));
    const list = Column.Int32.pipe(
      Column.foreignKey((() => [TagUser, pending]) as unknown as () => readonly [typeof TagUser, typeof Legacy]),
    );
    expect(Column.info(list).tags).toEqual(["TagUser.id"]);
    settle(Legacy);
    await pending;
    expect(Column.info(list).tags).toEqual(["TagUser.id", "Legacy.id"]);
  });

  test("a code-split thunk is omitted until it settles, and the fk check skips it rather than guessing", async () => {
    let settle: (cls: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => (settle = resolve));
    class Split extends Model.define("Split", "splits", {
      id: Column.Int32,
      userId: Column.Int32.pipe(Column.foreignKey((() => pending) as unknown as () => typeof TagUser)),
    })
      .associations(
        (Base) =>
          class extends Base {
            user = Association.belongsTo(TagUser);
          },
      )
      .base() {}
    expect(Model.columns(Split).find((c) => c.name === "userId")?.tags).toBeUndefined();
    // the key is absent, not present with undefined, until a tag resolves
    expect("tags" in Model.columns(Split).find((c) => c.name === "userId")!).toBe(false);
    expect("tags" in Model.columns(Split).find((c) => c.name === "id")!).toBe(true);
    settle(Legacy);
    await pending;
    expect(Model.columns(Split).find((c) => c.name === "userId")?.tags).toEqual(["Legacy.id"]);
  });

  test("a thunk that yields something that is not a model class is refused by name on read", () => {
    const bad = Column.Int32.pipe(Column.foreignKey((() => 42) as unknown as () => typeof TagUser));
    expect(() => Column.info(bad).tags).toThrow(
      /Column\.foreignKey: the thunk returned something that is not a model class/,
    );
  });

  test("a split import that fails is refused by name on the next read, never an unhandled rejection", async () => {
    let fail: (error: Error) => void = () => {};
    const pending = new Promise<unknown>((_resolve, reject) => (fail = reject));
    const broken = Column.Int32.pipe(Column.foreignKey((() => pending) as unknown as () => typeof TagUser));
    expect(Column.info(broken).tags).toBeUndefined();
    fail(new Error("no such module"));
    await pending.catch(() => undefined);
    expect(() => Column.info(broken).tags).toThrow(/Column\.foreignKey: the target import failed: no such module/);
  });

  test("a codec over an Int64 mode keeps the mode: the constructor, the id kind and the value-type rule read it", () => {
    const Checked = Column.Int64.bigint.pipe(
      Column.decodeTo(Schema.BigInt, { decode: (b) => b, encode: (b) => b }),
    );
    expect(Column.info(Checked).int64Mode).toBe("bigint");
    expect(Column.constructorOf(Checked)).toBe("Column.Int64.bigint");
    class HugeChecked extends Model.define("HugeChecked", "huge_checkeds", { id: Checked }).base() {}
    expect(Reflect_.idKind(HugeChecked)).toBe("bigint");
    class Owner extends Model.define("Owner", "owners", {
      id: Column.Int32,
      hugeId: Column.Int64.bigint.pipe(Column.foreignKey(() => HugeChecked)),
    })
      .associations(
        (Base) =>
          class extends Base {
            huge = Association.belongsTo(HugeChecked);
          },
      )
      .base() {}
    expect(Model.columns(Owner).find((c) => c.name === "hugeId")?.tags).toEqual(["HugeChecked.id"]);
  });

  test("Model.self tags with the model's own id tag, inside Nullable too", () => {
    class Node extends Model.define("Node", "nodes", {
      id: Column.Int32,
      parentId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(Model.self))),
      rootId: Column.Int32.pipe(Column.foreignKey(Model.self)),
    })
      .associations(
        (Base) =>
          class extends Base {
            parent = Association.belongsTo(Node, { foreignKey: () => this.parentId });
          },
      )
      .base() {}
    const columns = Model.columns(Node);
    expect(columns.find((c) => c.name === "parentId")?.tags).toEqual(["Node.id"]);
    expect(columns.find((c) => c.name === "rootId")?.tags).toEqual(["Node.id"]);
    expect(columns.find((c) => c.name === "parentId")?.kind).toBe("int32");
  });

  test("a Schema.brand over a Nullable tagged column defines, its tags read through both wrappers", () => {
    class Branded extends Model.define("Branded", "brandeds", {
      id: Column.Int32,
      parentId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => [Model.self, TagUser]))).pipe(Schema.brand("Anything")),
      legacyId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => Legacy))).pipe(Schema.brand("Anything")),
      selfId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(Model.self))).pipe(Schema.brand("Anything")),
    }).base() {}
    const columns = Model.columns(Branded);
    expect(columns.find((c) => c.name === "parentId")?.tags).toEqual(["Branded.id", "TagUser.id"]);
    expect(columns.find((c) => c.name === "legacyId")?.tags).toEqual(["Legacy.id"]);
    expect(columns.find((c) => c.name === "selfId")?.tags).toEqual(["Branded.id"]);
  });

  test("a list form naming Model.self under a stacked self form keeps the owner: both resolve to the model's tag, reported once", () => {
    class Node extends Model.define("Node", "nodes", {
      id: Column.Int32,
      rootId: Column.Int32.pipe(Column.foreignKey(() => [TagUser, Model.self]), Column.foreignKey(Model.self)),
      parentId: Column.Nullable(
        Column.Int32.pipe(Column.foreignKey(() => [TagUser, Model.self]), Column.foreignKey(Model.self)),
      ),
    }).base() {}
    const columns = Model.columns(Node);
    expect(columns.find((c) => c.name === "rootId")?.tags).toEqual(["Node.id", "TagUser.id"]);
    expect(columns.find((c) => c.name === "parentId")?.tags).toEqual(["Node.id", "TagUser.id"]);
    // the owner is what the list's self resolves through: a list naming it
    // twice is refused under the stacked form as it is on its own
    expect(() => {
      class Twice extends Model.define("Twice", "twices", {
        id: Column.Int32,
        parentId: Column.Int32.pipe(Column.foreignKey(() => [Model.self, Model.self]), Column.foreignKey(Model.self)),
      }).base() {}
      return Model.columns(Twice);
    }).toThrow(/Column\.foreignKey: the targets list names Twice twice; list each target once/);
  });

  test("define tags the id column automatically", () => {
    class Widget extends Model.define("Widget", "widgets", {
      id: Column.Int32.pipe(Column.primaryKey),
    }).base() {}
    expect(Model.columns(Widget).find((c) => c.name === "id")?.tags).toEqual(["Widget.id"]);
    // a redundant self tag on id is not doubled
    class Gizmo extends Model.define("Gizmo", "gizmos", {
      id: Column.Int32.pipe(Column.foreignKey(Model.self)),
    }).base() {}
    expect(Model.columns(Gizmo).find((c) => c.name === "id")?.tags).toEqual(["Gizmo.id"]);
    // a different manual tag intersects with the automatic one (brands
    // report first, then the thunk tags)
    class Import extends Model.define("Import", "imports", { id: Column.Int32 }).base() {}
    class LegacyId extends Model.define("LegacyId", "legacy_ids", {
      id: Column.Int32.pipe(Column.foreignKey(() => Import)),
    }).base() {}
    expect(Model.columns(LegacyId).find((c) => c.name === "id")?.tags).toEqual(["LegacyId.id", "Import.id"]);
  });

  test("a wrong or stale fk tag is refused at first reflection", () => {
    class Team extends Model.define("Team", "teams", { id: Column.Int32 }).base() {}
    class Player extends Model.define("Player", "players", {
      id: Column.Int32,
      teamId: Column.Int32.pipe(Column.foreignKey(() => TagUser)),
    })
      .associations(
        (Base) =>
          class extends Base {
            team = Association.belongsTo(Team);
          },
      )
      .base() {}
    expect(() => Model.columns(Player)).toThrow(
      /"team" on Player: foreign-key column "team_id" on Player is tagged \[TagUser\.id\].*\[Team\.id\]/s,
    );
    // reflecting a has side reaches its named inverse, whose key is checked
    // on the child against the child's declared target
    class Kennel extends Model.define("Kennel", "kennels", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            dogs = Association.hasMany(Dog, { inverse: (d) => d.kennel });
          },
      )
      .base() {}
    class Dog extends Model.define("Dog", "dogs", {
      id: Column.Int32,
      kennelId: Column.Int32.pipe(Column.foreignKey(() => Team)),
    })
      .associations(
        (Base) =>
          class extends Base {
            kennel = Association.belongsTo(Kennel);
          },
      )
      .base() {}
    expect(() => Model.columns(Kennel)).toThrow(
      /"kennel" on Dog: foreign-key column "kennel_id" on Dog is tagged \[Team\.id\].*\[Kennel\.id\]/s,
    );
    // matching and absent tags pass
    class Owner extends Model.define("Owner", "owners", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            pets = Association.hasMany(Pet, { inverse: (p) => p.owner });
          },
      )
      .base() {}
    class Pet extends Model.define("Pet", "pets", {
      id: Column.Int32,
      ownerId: Column.Int32.pipe(Column.foreignKey(() => Owner)),
      breederId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            owner = Association.belongsTo(Owner);
          },
      )
      .base() {}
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
    const kinds: Exclude<Column.Kind, "array">[] = [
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

describe("write-side declarations", () => {
  test("immutable, lockVersion and generate read back through Column.info", () => {
    const make = () => "x";
    const column = Column.String.pipe(Column.generate(make, { onUpdate: true }), Column.immutable);
    expect(Column.info(column)).toEqual({
      kind: "text",
      immutable: true,
      generate: { make, onUpdate: true },
    });
    expect(Column.info(Column.String.pipe(Column.generate(make)))).toEqual({
      kind: "text",
      generate: { make, onUpdate: false },
    });
    expect(Column.info(Column.Int32.pipe(Column.lockVersion))).toEqual({ kind: "int32", lockVersion: true });
    // the presets: createdAt is generated and immutable, updatedAt generated on update too
    expect(Column.info(Column.createdAt)).toMatchObject({ kind: "instant", immutable: true });
    expect(Column.info(Column.createdAt).generate?.onUpdate).toBe(false);
    expect(Column.info(Column.updatedAt).generate?.onUpdate).toBe(true);
    expect(Column.info(Column.updatedAt).immutable).toBeUndefined();
    // inside Nullable: the declaration reads through the wrapper
    expect(Column.info(Column.Nullable(Column.String).pipe(Column.immutable)).immutable).toBe(true);
  });

  test("Column.encode runs the full schema encode, so a plain column's check refuses a bad value", () => {
    expect(Column.encode(Column.Literal("a", "b"), "a")).toBe("a");
    expect(() => Column.encode(Column.Literal("a", "b"), "c")).toThrow();
    expect(() => Column.encode(Column.Int32, "1")).toThrow();
    expect(Column.encode(Column.Nullable(Column.Int32), null)).toBeNull();
    expect(Column.encode(Column.Int32.pipe(Column.generated), 3)).toBe(3);
    expect(Column.encode(Column.Instant, Temporal.Instant.from("2026-01-01T00:00:00Z"))).toBe(
      "2026-01-01T00:00:00Z",
    );
  });
});
