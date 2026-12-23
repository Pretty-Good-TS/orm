import { describe, expectTypeOf, test } from "vitest";
import { Schema } from "effect";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { PaymentMethod, User } from "../helpers/models.js";
import Orm from "../../src/Orm.js";

// Column metadata combinators leave the decoded type alone: a column with
// annotations reads, filters and narrows exactly like the bare schema. The
// write-side combinators (generated, defaultTo, immutable, lockVersion,
// generate) add an `orm/` brand the payload types read and every value door
// strips (writes.md §3); the rest add nothing at the type level. Pinned
// with negative assertions so an `any` leak cannot pass silently.

class Gadget extends Model.define("Gadget", "gadgets", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  kind: Column.Literal("widget", "gizmo").pipe(Column.defaultTo("widget")),
  retiredAt: Column.Nullable(Column.Instant).pipe(Column.dbType("timestamptz")),
})
  .scope({
    widgets: Model.scope((q) => q.where({ kind: "widget" }), {
      narrows: true,
    }),
  })
  .base() {}

describe("column metadata types", () => {
  test("annotated columns keep their decoded property types", async () => {
    const gadget = (await Gadget.first())!;
    const id: number = gadget.id;
    const kind: "widget" | "gizmo" = gadget.kind;
    const retiredAt: Temporal.Instant | null = gadget.retiredAt;
    void id;
    void kind;
    void retiredAt;
    // @ts-expect-error — id is a number, not a string (an unused directive
    // here would mean the combinators erased the schema type to any)
    const bad: string = gadget.id;
    void bad;
  });

  test("literal columns still narrow through scopes when annotated", async () => {
    const widget = (await Gadget.widgets().first())!;
    const kind: "widget" = widget.kind;
    void kind;
    // @ts-expect-error — narrowed away
    const gizmo: "gizmo" = widget.kind;
    void gizmo;
  });

  test("criteria stay type-checked on annotated columns", () => {
    void Gadget.where({ kind: "gizmo" });
    // @ts-expect-error — not a member of the literal union
    void Gadget.where({ kind: "sprocket" });
    // @ts-expect-error — id is a number
    void Gadget.where({ id: "1" });
  });

  test("temporal columns carry comparisons and aggregate types", () => {
    // Comparable arm: Temporal columns compare like numbers/strings do
    void Gadget.where((g) => g.retiredAt.gte(Temporal.Instant.from("2026-01-01T00:00:00Z")));
    void Gadget.where((g) => g.retiredAt.isNull());
    // @ts-expect-error — like is a string operator
    void Gadget.where((g) => g.retiredAt.like("2026%"));
    // @ts-expect-error — a PlainDate is not an Instant
    void Gadget.where((g) => g.retiredAt.gte(Temporal.PlainDate.from("2026-01-01")));
    // min/max return the column's own domain, nullable
    expectTypeOf(Gadget.max((g) => g.retiredAt)).toEqualTypeOf<
      Orm.EffectPromise<Temporal.Instant | null, Orm.ReadError>
    >();
    // @ts-expect-error — sum stays numeric; an Instant column cannot sum
    void Gadget.sum((g) => g.retiredAt);
  });

  test("Duration comparison is available under a duration-ordering dialect", async () => {
    // The registered adapter is KyselyAdapter<TestDatabase, "postgres">
    // (tests/helpers/registry.ts), whose dialect orders durations — so the
    // comparison surface is offered. A "mysql"/"sqlite" registration would
    // block it (the type-level half of the dialect capability).
    class Job extends Model.define("Job", "jobs", {
      id: Column.Int32,
      ran: Column.Duration,
    }).base() {}
    const job = (await Job.first())!;
    expectTypeOf(job.ran).toEqualTypeOf<Column.Branded<Temporal.Duration, "duration">>();
    // equality is always offered (storage + by-value equality, any dialect)
    void Job.where((j) => j.ran.eq(Temporal.Duration.from("PT1H")));
    void Job.where((j) => j.ran.neq(Temporal.Duration.from("PT1H")));
    void Job.where((j) => j.ran.in([Temporal.Duration.from("PT1H")]));
    // ordering/comparison is offered because the dialect orders durations
    void Job.where((j) => j.ran.gt(Temporal.Duration.from("PT1H")));
    void Job.order((j) => j.ran);
    expectTypeOf(Job.max((j) => j.ran)).toEqualTypeOf<
      Orm.EffectPromise<Temporal.Duration | null, Orm.ReadError>
    >();
    expectTypeOf(Job.min((j) => j.ran)).toEqualTypeOf<
      Orm.EffectPromise<Temporal.Duration | null, Orm.ReadError>
    >();
    // @ts-expect-error — like is a string operator
    void Job.where((j) => j.ran.like("PT%"));
    // @ts-expect-error — sum is numeric only, never a duration
    void Job.sum((j) => j.ran);
  });

  test("the dialect gate reaches durations through a singular path too", async () => {
    class Detail extends Model.define("Detail", "details", {
      id: Column.Int32,
      jobId: Column.Int32,
      span: Column.Duration,
    })
      .associations(
        (Base) =>
          class extends Base {
            job = Association.belongsTo(Job);
          },
      )
      .base() {}
    class Job extends Model.define("Job", "jobs", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            detail = Association.hasOne(Detail, { inverse: (d) => d.job });
          },
      )
      .base() {}
    // under the postgres registration a path-reached duration scalar
    // compares and orders (the scalar side of the gate), same as an own
    // column — the mysql program pins the negative half
    void Job.where((j) => j.detail.span.eq(Temporal.Duration.from("PT1H")));
    void Job.where((j) => j.detail.span.gt(Temporal.Duration.from("PT1H")));
    void Job.order((j) => j.detail.span);
  });

  test("Model.columns carries the ColumnInfo shape", () => {
    const infos = Model.columns(Gadget);
    const info: Column.Info = infos[0]!;
    const kind: Column.Kind | undefined = info.kind;
    const dbType: string | undefined = info.dbType;
    void kind;
    void dbType;
    // @ts-expect-error — kind is the ORM vocabulary, not any string
    const bogusKind: "integer" = info.kind;
    void bogusKind;
    // @ts-expect-error — the ORM's own declarations are structured
    const bogus: number = infos[0]!.kind;
    void bogus;
  });

  test("app metadata is typed by the registered declaration", () => {
    // the main program declares `columnMeta: { label?, expose? }`
    // (tests/helpers/registry.ts), so reads are typed, not `unknown`
    const label: string | undefined = Model.columns(Gadget)[0]!.meta?.label;
    void label;
    // @ts-expect-error — not a declared key
    void Model.columns(Gadget)[0]!.meta?.description;

    void Column.String.pipe(Column.meta({ label: "Name", expose: true }));
    // @ts-expect-error — a typo is an unknown key at the definition site
    void Column.String.pipe(Column.meta({ labell: "Name" }));
    // @ts-expect-error — and a declared key still has to hold its type
    void Column.String.pipe(Column.meta({ label: 7 }));
  });

  test("numeric constructors decode to their declared domains", async () => {
    class Ledger extends Model.define("Ledger", "ledgers", {
      id: Column.Int32,
      safe: Column.Int64.number,
      full: Column.Int64.bigint,
      ratio: Column.Float64,
      amount: Column.Numeric(12, 2),
    }).base() {}
    const row = (await Ledger.first())!;
    expectTypeOf(row.safe).toEqualTypeOf<Column.Branded<number, "int64">>();
    expectTypeOf(row.full).toEqualTypeOf<Column.Branded<bigint, "int64">>();
    expectTypeOf(row.ratio).toEqualTypeOf<Column.Branded<number, "float64">>();
    // a numeric column is exact-decimal text, never a lossy JS number
    expectTypeOf(row.amount).toEqualTypeOf<Column.Branded<string, "numeric">>();
    // @ts-expect-error — Int64 is not a schema; its decode mode is chosen
    // explicitly (Column.Int64.number / Column.Int64.bigint)
    void Model.define("Bad", "bads", { id: Column.Int32, n: Column.Int64 });
  });
});

describe("find takes the model's id type", () => {
  class Big extends Model.define("BigFind", "bigs", { id: Column.Int64.bigint }).base() {}
  class Named extends Model.define("NamedFind", "nameds", { id: Column.String }).base() {}
  test("a bigint id, a string id, and a number id each accept their own type only", () => {
    void Big.find(1n);
    void Big.find(1n, 2n);
    void Big.where({ id: 1n }).find(1n);
    void Named.find("w-1");
    void User.find(1);
    // @ts-expect-error a bigint id is not a number
    void Big.find(1);
    // @ts-expect-error a string id is not a number
    void Named.find(1);
    // @ts-expect-error a number id is not a string
    void User.find("1");
    // @ts-expect-error on the relation form too
    void Big.where({ id: 1n }).find(1);
  });
});

declare const userId: number & Brand.Brand<"User.id">;
declare const foreignId: number & Brand.Brand<"Organization.id">;

describe("identity tags", () => {
  test("ids carry the automatic tag; untagged values still flow in", async () => {
    const user = (await User.first())!;
    expectTypeOf(user.id).toEqualTypeOf<
      Column.Branded<number, "int32"> & Brand.Brand<"orm/generated"> & Brand.Brand<"User.id"> & Brand.Brand<"orm/prop:id">
    >();
    // tagged values are still plain numbers to everything downstream
    const asNumber: number = user.id;
    void asNumber;
    // literals and plain numbers make no claim, so they always pass
    void User.where({ id: 1 });
    void User.where({ id: [1, 2] });
    void PaymentMethod.where({ userId: 3 });
    void PaymentMethod.updateAll({ userId: 4 });
  });

  test("a value tagged for another model is refused at the criteria doors", () => {
    // the right tag passes, alone and element-wise
    void PaymentMethod.where({ userId });
    void PaymentMethod.where({ userId: [userId, 2] });
    void PaymentMethod.findBy({ userId });
    void PaymentMethod.updateAll({ userId });
    // @ts-expect-error — an Organization.id cannot filter a User.id column
    void PaymentMethod.where({ userId: foreignId });
    // @ts-expect-error — element-wise in arrays too
    void PaymentMethod.where({ userId: [foreignId] });
    // @ts-expect-error — findBy is the same door
    void PaymentMethod.findBy({ userId: foreignId });
    // @ts-expect-error — and updateAll
    void PaymentMethod.updateAll({ userId: foreignId });
    // @ts-expect-error — chained relations keep the guard
    void PaymentMethod.cards().where({ userId: foreignId });
  });

  test("tags guard assignment, not arithmetic or comparisons", () => {
    // aggregating a tagged column stays legal
    void PaymentMethod.sum((pm) => pm.id);
    void PaymentMethod.max((pm) => pm.id);
    // ref-vs-ref comparisons match on the base type, tags aside
    void PaymentMethod.where((pm) => pm.chargesCount.gt(5));
    void User.where((u) =>
      u.paymentMethods.some((pm) => pm.userId.eq(u.id)),
    );
  });
});

describe("kind brands", () => {
  test("every constructor's value type names its kind", () => {
    expectTypeOf<Column.KindOf<typeof Column.Int32.Type>>().toEqualTypeOf<"int32">();
    expectTypeOf<Column.KindOf<typeof Column.Float64.Type>>().toEqualTypeOf<"float64">();
    expectTypeOf<Column.KindOf<typeof Column.String.Type>>().toEqualTypeOf<"text">();
    expectTypeOf<Column.KindOf<typeof Column.Instant.Type>>().toEqualTypeOf<"instant">();
    expectTypeOf<Column.KindOf<number>>().toEqualTypeOf<never>();
    // Nullable and tags leave the kind readable; Untagged strips it
    expectTypeOf<
      Column.KindOf<Schema.NullOr<typeof Column.Int32>["Type"]>
    >().toEqualTypeOf<"int32">();
    expectTypeOf<Column.KindOf<Column.Untagged<typeof Column.Int32.Type>>>().toEqualTypeOf<never>();
    expectTypeOf<Column.Untagged<typeof Column.Int32.Type>>().toEqualTypeOf<number>();
  });

  test("a record field carries the brand; criteria do not", () => {
    void User.where((u) => u.id.eq(1)); // a plain literal is accepted at the door
    void User.where({ email: "a@x.com" });
    expectTypeOf<Column.KindOf<User["email"]>>().toEqualTypeOf<"text">();
    expectTypeOf<Column.KindOf<User["id"]>>().toEqualTypeOf<"int32">(); // beside its tag
  });
});

describe("Column.foreignKey thunks and Model.self", () => {
  class TagUser extends Model.define("TagUser", "tag_users", { id: Column.Int32 }).base() {}
  class Node extends Model.define("Node", "nodes", {
    id: Column.Int32,
    userId: Column.Int32.pipe(Column.foreignKey(() => TagUser)),
    parentId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(Model.self))),
    rootId: Column.Int32.pipe(Column.foreignKey(Model.self)),
  }).base() {}

  test("a thunk brands with the target's id tag; Model.self with the owner's", async () => {
    const node = (await Node.first())!;
    expectTypeOf<Column.TagOf<typeof node.userId>>().toEqualTypeOf<"TagUser.id">();
    expectTypeOf<Column.TagOf<NonNullable<typeof node.parentId>>>().toEqualTypeOf<"Node.id">();
    expectTypeOf<Column.TagOf<typeof node.rootId>>().toEqualTypeOf<"Node.id">();
    expectTypeOf<Column.KindOf<typeof node.rootId>>().toEqualTypeOf<"int32">();
    expectTypeOf<Column.Untagged<typeof node.parentId>>().toEqualTypeOf<number | null>();
    // the sentinel is excluded from TagOf like every orm/ brand
    const raw = Column.Int32.pipe(Column.foreignKey(Model.self));
    expectTypeOf<Column.TagOf<(typeof raw)["Type"]>>().toEqualTypeOf<never>();
  });

  test("a single self form stacked over a list naming Model.self: both resolve to the owner, the value untags to the base", async () => {
    // the shape single-table inheritance will want: the id column is the
    // model's own id AND one of a listed set
    class Tree extends Model.define("Tree", "trees", {
      id: Column.Int32,
      rootId: Column.Int32.pipe(Column.foreignKey(() => [TagUser, Model.self]), Column.foreignKey(Model.self)),
      parentId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => [TagUser, Model.self]), Column.foreignKey(Model.self))),
    }).base() {}
    const tree = (await Tree.first())!;
    expectTypeOf<Column.TagOf<typeof tree.rootId>>().toEqualTypeOf<"TagUser.id" | "Tree.id">();
    expectTypeOf<Column.StackedTags<typeof tree.rootId>>().toEqualTypeOf<"Tree.id">();
    expectTypeOf<Column.ListedTags<typeof tree.rootId>>().toEqualTypeOf<"TagUser.id">();
    expectTypeOf<Column.Untagged<typeof tree.rootId>>().toEqualTypeOf<number>();
    expectTypeOf<Column.Untagged<typeof tree.parentId>>().toEqualTypeOf<number | null>();
    // the sentinel is gone from every brand once owned
    expectTypeOf<Extract<Column.BrandKeys<typeof tree.rootId>, "orm/self">>().toEqualTypeOf<never>();
    void Tree.where({ rootId: 1 });
    void Tree.where({ rootId: tree.id });
    void Tree.where({ parentId: tree.rootId });
    void Tree.create({ id: 1, rootId: 1, parentId: null });
    // before ownership the value still untags to the base (the define-time
    // value-type rule compares it to the id)
    const declared = Column.Int32.pipe(Column.foreignKey(() => [TagUser, Model.self]), Column.foreignKey(Model.self));
    expectTypeOf<Column.Untagged<(typeof declared)["Type"]>>().toEqualTypeOf<number>();
  });

  test("a brand over a Nullable self key: the sentinel is rewritten beneath the brand, not stacked beside it", async () => {
    class Branded extends Model.define("Branded", "brandeds", {
      id: Column.Int32,
      selfId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(Model.self))).pipe(Schema.brand("Anything")),
    }).base() {}
    const branded = (await Branded.first())!;
    expectTypeOf<Extract<Column.BrandKeys<NonNullable<typeof branded.selfId>>, "orm/self">>().toEqualTypeOf<never>();
    // a plain brand reads as a tag like any non-orm brand; untagging strips
    // both (the brand over the Nullable folds null away: `null & Brand` is
    // never, effect's own shape for a brand over a nullable schema)
    expectTypeOf<Column.TagOf<typeof branded.selfId>>().toEqualTypeOf<"Anything" | "Branded.id">();
    expectTypeOf<Column.Untagged<typeof branded.selfId>>().toEqualTypeOf<number>();
  });

  test("tagged values stay nominal across models at the criteria door", async () => {
    const node = (await Node.first())!;
    void Node.where({ parentId: 1 });
    void Node.where({ parentId: node.rootId });
    // @ts-expect-error a TagUser id does not fill a Node id
    void Node.where({ parentId: node.userId });
    // @ts-expect-error the string form is gone
    void Column.Int32.pipe(Column.foreignKey("User.id"));
  });
});

describe("Column.collation and the adapter's collation option", () => {
  test("a name or a comparison; the column's type is unchanged", () => {
    const named = Column.String.pipe(Column.collation("de-x-icu"));
    const stated = Column.Nullable(Column.String).pipe(Column.collation({ compare: (a, b) => a.length - b.length }));
    expectTypeOf(named).toEqualTypeOf<typeof Column.String>();
    expectTypeOf(stated["Type"]).toEqualTypeOf<(typeof Column.String)["Type"] | null>();
    // @ts-expect-error a number is neither
    void Column.String.pipe(Column.collation(1));
    // @ts-expect-error a comparison has compare
    void Column.String.pipe(Column.collation({ equal: () => true }));
  });
});
