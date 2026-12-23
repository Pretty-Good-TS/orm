import type { Generated, Insertable, Kysely, Selectable } from "kysely";
import { describe, expectTypeOf, test } from "vitest";
import { Schema } from "effect";
import {
  KyselyAdapter,
  type ScopedTableQuery,
  type TableFilter,
  type TableQuery,
} from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import type { TableOf } from "../../src/model/Relation.js";
import type Case from "../../src/utils/Case.mts";
import { PaymentMethod, User } from "../helpers/models.js";
import type { TestDatabase } from "../helpers/registry.js";

// Composing ORM relations into hand-written kysely queries. The adapter's
// `DB` schema types the produced filter against the relation's table, so a
// filter only plugs into queries that actually have that table in scope.

interface TestDB {
  users: { id: number; email: string; role: string };
  payment_methods: {
    id: number;
    user_id: number;
    kind: string;
    status: string;
    charges_count: number;
  };
}

declare const db: Kysely<TestDB>;
declare const anyDb: Kysely<any>;
declare const adapter: KyselyAdapter<TestDB>;
declare const untyped: KyselyAdapter;

describe("kysely composition types", () => {
  test("relations carry their table name as a type-level literal", () => {
    expectTypeOf<TableOf<ReturnType<typeof User.admins>>>().toEqualTypeOf<"users">();
    expectTypeOf<
      TableOf<ReturnType<typeof PaymentMethod.byKind>>
    >().toEqualTypeOf<"payment_methods">();
    // Chaining keeps the literal.
    const chained = User.admins().where({ id: 1 }).limit(3);
    expectTypeOf<TableOf<typeof chained>>().toEqualTypeOf<"users">();
  });

  test("a filter plugs into a query on the relation's table", () => {
    void db.selectFrom("users").where(adapter.filter(User.admins()));
    void db
      .selectFrom("users")
      .where(adapter.filter(User.admins().where({ email: "a@x.com" })));
  });

  test("a filter plugs into a join that has the table in scope", () => {
    void db
      .selectFrom("users")
      .innerJoin("payment_methods", "payment_methods.user_id", "users.id")
      .where(adapter.filter(User.admins()))
      .where(adapter.filter(PaymentMethod.byKind("card")));
  });

  test("a filter is rejected where its table is not in scope", () => {
    // @ts-expect-error — the query has no users table in scope
    void db.selectFrom("payment_methods").where(adapter.filter(User.admins()));
  });

  test("an aliased filter targets the name the query binds the table under", () => {
    void db.selectFrom("users as u").where(adapter.filter(User.admins(), "u"));
    void db
      .selectFrom("payment_methods")
      .innerJoin("users as u", "u.id", "payment_methods.user_id")
      .where(adapter.filter(User.admins(), "u"));
    // self-join: two occurrences of one table, one predicate per alias
    void db
      .selectFrom("users as author")
      .innerJoin("users as reviewer", "reviewer.id", "author.id")
      .where(adapter.filter(User.admins(), "reviewer"));
    // ...and it plugs into join-on callbacks and CTEs carrying the full row
    void db
      .selectFrom("payment_methods")
      .innerJoin("users as u", (join) =>
        join
          .onRef("u.id", "=", "payment_methods.user_id")
          .on(adapter.filter(User.admins(), "u")),
      );
    // @ts-expect-error — no "x" alias in this query's scope
    void db.selectFrom("users as u").where(adapter.filter(User.admins(), "x"));
    // prettier-ignore
    // @ts-expect-error — "u" is payment_methods here, not users
    void db.selectFrom("payment_methods as u").where(adapter.filter(User.admins(), "u"));
    // @ts-expect-error — the table-qualified filter does not fit under an alias
    void db.selectFrom("users as u").where(adapter.filter(User.admins()));
  });

  test("Model.cols / Model.alias are qualified snake literals in model space", () => {
    expectTypeOf(User.cols.id).toEqualTypeOf<"users.id">();
    expectTypeOf(
      PaymentMethod.cols.chargesCount,
    ).toEqualTypeOf<"payment_methods.charges_count">();
    const u = User.alias("u");
    expectTypeOf(u.from).toEqualTypeOf<"users as u">();
    expectTypeOf(u.name).toEqualTypeOf<"u">();
    expectTypeOf(u.cols.email).toEqualTypeOf<"u.email">();
    // property accesses compose into typed queries end to end — no raw strings
    void db
      .selectFrom(User.table)
      .innerJoin(PaymentMethod.table, PaymentMethod.cols.userId, User.cols.id)
      .orderBy(PaymentMethod.cols.chargesCount, "desc")
      .select(User.cols.email);
    void db.selectFrom(u.from).where(u.cols.id, ">", 5).selectAll();
    const w = User.alias("w");
    // @ts-expect-error — another alias's cols are not in scope
    void db.selectFrom(u.from).where(w.cols.id, ">", 5);
  });

  test("a relation whose table is absent from DB is rejected at the call", () => {
    interface UsersOnly {
      users: { id: number; email: string; role: string };
    }
    const narrow = null as unknown as KyselyAdapter<UsersOnly>;
    // @ts-expect-error — payment_methods is not in this adapter's DB schema
    void narrow.filter(PaymentMethod.byKind("card"));
  });

  test("the model ↔ schema column seam is verified at the composition site", () => {
    // A model that drifted: extra column the DB table doesn't have.
    class Drifted extends Model.define("Drifted", "users", {
      id: Column.Int32,
      nickName: Column.String, // no nick_name column in TestDB.users
    }).base() {}
    // @ts-expect-error — nick_name is missing from the DB schema's table
    void adapter.filter(Drifted.relation());

    // A model whose column type disagrees with the schema's.
    class Mistyped extends Model.define("Mistyped", "users", {
      id: Column.Int32,
      email: Column.Int32, // TestDB.users.email is a string
    }).base() {}
    // @ts-expect-error — email: model number vs db string
    void adapter.filter(Mistyped.relation());

    // Camel-case properties compare through the snake_case twin (userId →
    // user_id, chargesCount → charges_count) — the positive case is every
    // other PaymentMethod filter in this file.
    void adapter.filter(PaymentMethod.busy());
  });

  test("Column.name: Model.cols and the column seam read the stored name", () => {
    // `addressLine1` snake-cases to `address_line1`; the table has `address_line_1`
    interface Branches {
      branches: { id: number; address_line_1: string; address_line_2: string | null; owner_id: number };
    }
    const branchDb = null as unknown as Kysely<Branches>;
    const branchAdapter = null as unknown as KyselyAdapter<Branches>;
    class Branch extends Model.define("TypedBranch", "branches", {
      id: Column.Int32,
      addressLine1: Column.String.pipe(Column.name("address_line_1")),
      addressLine2: Column.Nullable(Column.String).pipe(Column.name("address_line_2")),
      ownerId: Column.Int32.pipe(Column.name("owner_id")),
    }).base() {}
    expectTypeOf(Branch.cols.addressLine1).toEqualTypeOf<"branches.address_line_1">();
    expectTypeOf(Branch.cols.addressLine2).toEqualTypeOf<"branches.address_line_2">();
    // a stated name equal to the rule's output is the same literal
    expectTypeOf(Branch.cols.ownerId).toEqualTypeOf<"branches.owner_id">();
    expectTypeOf(Branch.alias("b").cols.addressLine1).toEqualTypeOf<"b.address_line_1">();
    void branchDb.selectFrom(Branch.table).select([Branch.cols.addressLine1, Branch.cols.addressLine2]);
    // the record keeps the property name and the plain value type
    expectTypeOf<Column.Untagged<Branch["addressLine1"]>>().toEqualTypeOf<string>();
    void Branch.where({ addressLine1: "x" });
    void branchAdapter.filter(Branch.relation());

    // without the override the seam reports the snake_case name as missing
    class Unnamed extends Model.define("TypedUnnamed", "branches", {
      id: Column.Int32,
      addressLine1: Column.String,
    }).base() {}
    expectTypeOf(Unnamed.cols.addressLine1).toEqualTypeOf<"branches.address_line1">();
    // @ts-expect-error — address_line1 is missing from the DB schema's table
    void branchAdapter.filter(Unnamed.relation());

    // a name that is not a string literal is refused at the pipe
    const wide: string = "address_line_1";
    // @ts-expect-error — Column.name: the stored column name must be a string literal
    void Column.String.pipe(Column.name(wide));
  });

  test("Case's type-level snake-casing mirrors the runtime snakeCase", () => {
    type SnakeCase<S extends string> = Case.FromCamel<S> extends infer Words
      extends string[]
      ? Case.ToSnake<Words>
      : never;
    expectTypeOf<SnakeCase<"chargesCount">>().toEqualTypeOf<"charges_count">();
    expectTypeOf<SnakeCase<"userId">>().toEqualTypeOf<"user_id">();
    expectTypeOf<SnakeCase<"id">>().toEqualTypeOf<"id">();
    // acronym boundary (regex pass 2): _ between two uppers before a lower
    expectTypeOf<SnakeCase<"HTTPServer">>().toEqualTypeOf<"http_server">();
    // ...but not before a digit
    expectTypeOf<SnakeCase<"ABC1">>().toEqualTypeOf<"abc1">();
    // digit → upper is a boundary (pass 1: [a-z0-9])
    expectTypeOf<SnakeCase<"a1B">>().toEqualTypeOf<"a1_b">();
  });

  test("non-relations are rejected", () => {
    // @ts-expect-error — not a relation
    void adapter.filter({ some: "object" });
    // @ts-expect-error — a model class is not a relation; call a scope or .relation()
    void adapter.filter(User);
  });

  test("an untyped adapter composes loosely", () => {
    void anyDb.selectFrom("anything").where(untyped.filter(User.admins()));
  });

  test("adapter.query anchors native builders by table name or model class", () => {
    expectTypeOf(adapter.query("users")).toEqualTypeOf<
      TableQuery<TestDB, "users">
    >();
    expectTypeOf(adapter.query(User)).toEqualTypeOf<
      TableQuery<TestDB, "users">
    >();
    void adapter.query(User).select.selectAll().where("users.role", "=", "x");
    void adapter.query(User).update.set({ role: "member" });
    void adapter
      .query(PaymentMethod)
      .insert.values({ id: 9, user_id: 1, kind: "card", status: "ok", charges_count: 0 });
    void adapter.query(User).delete.where("users.id", "=", 3);
    // @ts-expect-error — wrong table's column on the anchored builder
    void adapter.query(User).select.selectAll().where("payment_methods.kind", "=", "x");
    // @ts-expect-error — unknown column in set
    void adapter.query(User).update.set({ missing: 1 });
    // @ts-expect-error — not a table of this DB
    void adapter.query("missing_table");
  });

  test("a model whose table is typed string keeps the explanatory error on its native surface", () => {
    const tableName: string = "dynamic";
    class Dynamic extends Model.define("Dynamic", tableName, { id: Column.Int32 }).base() {}
    expectTypeOf(Dynamic.query).toEqualTypeOf<{
      "the registered adapter declares no native query surface for this table": string;
    }>();
    // @ts-expect-error no native surface is typed for a table the type does not name
    void Dynamic.query.select;
  });

  test("a relation type with no table named accepts every model's relation", () => {
    // Model.Relation and the trait views default their table to Adapter.UnknownTable
    const take = (relation: Model.Relation<User, {}>) => relation;
    void take(User.where({ id: 1 }));
    void take(User.relation());
  });

  test("the Registry types the ambient surface suite-wide (reference adapter)", async () => {
    // tests/helpers/registry.ts registers KyselyAdapter<TestDatabase> for
    // the whole test program — the reference implementation. (What an app
    // sees BEFORE registering is pinned in tests/registry/unregistered.)
    expectTypeOf(User.query).toEqualTypeOf<TableQuery<TestDatabase, "users">>();
    expectTypeOf(User.admins().query).toEqualTypeOf<
      ScopedTableQuery<TestDatabase, "users">
    >();
    expectTypeOf(User.admins().filter).toEqualTypeOf<
      TableFilter<TestDatabase, "users">
    >();
    void User.admins().filterAs("u");
    const user = (await User.first())!;
    expectTypeOf(user.paymentMethods.query).toEqualTypeOf<
      ScopedTableQuery<TestDatabase, "payment_methods">
    >();
    // ...and the registered builders stay schema-checked
    // @ts-expect-error — wrong table's column on the registered builder
    void User.query.select.selectAll().where("payment_methods.kind", "=", "x");
    // @ts-expect-error — a scoped anchor has no insert
    void User.admins().query.insert;
  });
});

// The models' Kysely schema, derived (KyselyAdapter.Table / Database): each
// column under its stored name (the name `Model.cols` qualifies), typed by
// its kind's wire form (the seam check's `Naming.WireOf`), null when
// nullable, Kysely's `Generated` when the database fills it. What an app
// registers instead of writing the schema by hand.
describe("KyselyAdapter.Table and KyselyAdapter.Database", () => {
  const Shape = Schema.Struct({ x: Schema.Number });
  class Gadget extends Model.define("Gadget", "gadgets", {
    id: Column.Int64.number.pipe(Column.primaryKey, Column.generated),
    ownerId: Column.Int32.pipe(Column.foreignKey(() => User)),
    serialNumber: Column.String,
    status: Column.Literal("ok", "retired").pipe(Column.defaultTo("ok")),
    priority: Column.Literal(1, 2),
    price: Column.Numeric(12, 2),
    weight: Column.Float64,
    active: Column.Boolean,
    retiredAt: Column.Nullable(Column.Instant),
    madeOn: Column.PlainDate,
    specs: Column.Json(Shape),
    notes: Column.Nullable(Column.Json(Shape)),
    addressLine1: Column.Nullable(Column.String),
    createdAt: Column.createdAt,
  }).base() {}

  test("a model's table: stored names, wire types by kind, null when nullable, Generated when the database fills it", () => {
    expectTypeOf<KyselyAdapter.Table<typeof Gadget>>().toEqualTypeOf<{
      id: Generated<number | bigint | string>;
      owner_id: number;
      serial_number: string;
      status: Generated<string>;
      priority: 1 | 2;
      price: string;
      weight: number;
      active: boolean;
      retired_at: string | null;
      made_on: string;
      specs: string;
      notes: string | null;
      address_line1: string | null;
      created_at: string;
    }>();
    // the row a select reads unwraps Generated
    expectTypeOf<Selectable<KyselyAdapter.Table<typeof Gadget>>["id"]>().toEqualTypeOf<number | bigint | string>();
  });

  test("a native insert may leave out what the database fills, never what the app generates", () => {
    type Insert = Insertable<KyselyAdapter.Table<typeof Gadget>>;
    const minimal: Insert = {
      owner_id: 1,
      serial_number: "s",
      priority: 1,
      price: "1.00",
      weight: 1,
      active: true,
      made_on: "2026-01-01",
      specs: "{}",
      created_at: "2026-01-01T00:00:00Z",
    };
    void minimal;
    // @ts-expect-error created_at is generated by the app (Column.createdAt), not by the database
    const missing: Insert = { ...minimal, created_at: undefined };
    void missing;
  });

  test("a stated column name (Column.name) is the table's key", () => {
    class Address extends Model.define("Address", "addresses", {
      id: Column.Int32.pipe(Column.generated),
      addressLine1: Column.String.pipe(Column.name("address_line_1")),
      zipCode: Column.Nullable(Column.String.pipe(Column.name("postcode"))),
      country: Column.String.pipe(Column.name("country_code"), Column.defaultTo("US")),
    }).base() {}
    expectTypeOf<KyselyAdapter.Table<typeof Address>>().toEqualTypeOf<{
      id: Generated<number>;
      address_line_1: string;
      postcode: string | null;
      country_code: Generated<string>;
    }>();
    // the seam check compares under the same stated names
    const derived = null as unknown as KyselyAdapter<KyselyAdapter.Database<[typeof Address]>>;
    void derived.filter(Address.where({ zipCode: null }));
  });

  test("a driver's wire form per kind overrides the default", () => {
    type Row = Selectable<KyselyAdapter.Table<typeof Gadget, { int64: string; numeric: number }>>;
    expectTypeOf<Row["id"]>().toEqualTypeOf<string>();
    expectTypeOf<Row["price"]>().toEqualTypeOf<number>();
    expectTypeOf<Row["serial_number"]>().toEqualTypeOf<string>();
    // @ts-expect-error a kind the ORM does not have
    type Unknown = KyselyAdapter.Table<typeof Gadget, { int128: string }>;
  });

  test("a list of models: tables keyed by name, trait columns included", () => {
    class Stamped extends Model.trait({ stampedAt: Column.Nullable(Column.Instant) }).base() {}
    class Ticket extends Model.define("Ticket", "tickets", {
      id: Column.Int32.pipe(Column.generated),
      ...Stamped.columns,
    })
      .with(Stamped)
      .base() {}
    type Database = KyselyAdapter.Database<[typeof User, typeof PaymentMethod, typeof Ticket]>;
    expectTypeOf<keyof Database>().toEqualTypeOf<"users" | "payment_methods" | "tickets">();
    expectTypeOf<Database["tickets"]>().toEqualTypeOf<{ id: Generated<number>; stamped_at: string | null }>();
    // the rows are the suite's hand-written reference schema
    expectTypeOf<Selectable<Database["users"]>>().toEqualTypeOf<TestDatabase["users"]>();
    expectTypeOf<Selectable<Database["payment_methods"]>>().toEqualTypeOf<TestDatabase["payment_methods"]>();
    // a readonly list (`as const`) reads the same
    const list = [User, Ticket] as const;
    expectTypeOf<keyof KyselyAdapter.Database<typeof list>>().toEqualTypeOf<"users" | "tickets">();
  });

  test("models sharing a table merge their columns into one table", () => {
    class Named extends Model.define("Named", "people", { id: Column.Int32, name: Column.String }).base() {}
    class Roled extends Model.define("Roled", "people", { id: Column.Int32, role: Column.Nullable(Column.String) }).base() {}
    expectTypeOf<KyselyAdapter.Database<[typeof Named, typeof Roled]>>().toEqualTypeOf<{
      people: { id: number; name: string; role: string | null };
    }>();
  });

  test("an adapter over the derived schema passes the model ↔ schema seam", () => {
    const derived = null as unknown as KyselyAdapter<KyselyAdapter.Database<[typeof Gadget]>>;
    void derived.filter(Gadget.where({ status: "ok" }));
    const overridden = null as unknown as KyselyAdapter<
      KyselyAdapter.Database<[typeof Gadget], { int64: string }>
    >;
    void overridden.filter(Gadget.relation());
  });
});
