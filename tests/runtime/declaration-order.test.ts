import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { seed } from "../helpers/models.js";

// Column.declarationOrder (derived-values.md): a literal column's declared
// order reaches every order-shaped surface through core's `among`
// derivation, so the builder emits derived operands, FakeAdapter sorts and
// filters through the matcher's evaluation of them, and the IR stays plain
// JSON. The declared order here ("card" before "bank") is the reverse of
// alphabetical, so a wrong lowering shows.

class OrderedPaymentMethod extends Model.define(
  "OrderedPaymentMethod",
  "payment_methods",
  {
    id: Column.Int32,
    userId: Column.Int32.pipe(Column.foreignKey(() => Holder)),
    kind: Column.Literal("card", "bank").pipe(Column.declarationOrder),
    status: Column.Literal("ok", "expired"),
    chargesCount: Column.Int32,
  },
)
  .associations(
    (Base) =>
      class extends Base {
        holder = Association.belongsTo(Holder, { foreignKey: () => this.userId });
      },
  )
  .base() {}

class Holder extends Model.define("Holder", "users", { id: Column.Int32 })
  .associations(
    (Base) =>
      class extends Base {
        methods = Association.hasMany(OrderedPaymentMethod, { inverse: (pm) => pm.holder });
      },
  )
  .base() {}

class OrderedNote extends Model.define("OrderedNote", "notes", {
  id: Column.Int32,
  subjectType: Column.Nullable(
    Column.Literal("PaymentMethod", "User").pipe(Column.declarationOrder),
  ),
  body: Column.String,
}).base() {}

class OrderedCharge extends Model.define("OrderedCharge", "charges", {
  id: Column.Int32,
  paymentMethodId: Column.Int32.pipe(Column.foreignKey(() => OrderedPaymentMethod)),
  amount: Column.Int32,
})
  .associations(
    (Base) =>
      class extends Base {
        paymentMethod = Association.belongsTo(OrderedPaymentMethod);
      },
  )
  .base() {}

const among = (list: readonly string[], column: string) => ({
  derived: { of: { column }, name: "orm.list.among", args: { list }, kind: "int32" },
});

describe("Column.declarationOrder", () => {
  test("order() sorts by declaration, and the IR carries among", async () => {
    const fake = new FakeAdapter(seed(), { models: [OrderedPaymentMethod] });
    const rows = await OrderedPaymentMethod.on(fake)
      .order((pm) => pm.kind)
      .order((pm) => pm.id)
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1, 2, 3, 4]);
    expect(json((fake.calls.at(-1) as { query: Query.Select }).query)).toMatchObject({
      order: [
        { operand: among(["card", "bank"], "kind"), direction: "asc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
    });
    const desc = await OrderedPaymentMethod.on(fake)
      .order((pm) => pm.kind, "desc")
      .order((pm) => pm.id)
      .all();
    expect(desc.map((pm) => pm.id)).toEqual([3, 4, 1, 2]);
  });

  test("gt/lt compare by position, with the value side lowered to its index", async () => {
    const fake = new FakeAdapter(seed(), { models: [OrderedPaymentMethod] });
    const after = await OrderedPaymentMethod.on(fake).where((pm) => pm.kind.gt("card")).all();
    expect(after.map((pm) => pm.id).sort()).toEqual([3, 4]);
    expect(json((fake.calls.at(-1) as { query: Query.Select }).query.conditions)).toEqual([
      { operand: among(["card", "bank"], "kind"), op: "gt", value: 0 },
    ]);
    const upTo = await OrderedPaymentMethod.on(fake).where((pm) => pm.kind.lte("card")).all();
    expect(upTo.map((pm) => pm.id).sort()).toEqual([1, 2]);
  });

  test("eq, in, and criteria stay by value", async () => {
    const fake = new FakeAdapter(seed(), { models: [OrderedPaymentMethod] });
    const rows = await OrderedPaymentMethod.on(fake).where({ kind: "bank" }).all();
    expect(rows.map((pm) => pm.id).sort()).toEqual([3, 4]);
    expect(json((fake.calls.at(-1) as { query: Query.Select }).query.conditions)).toEqual([
      { operand: { column: "kind" }, op: "eq", value: "bank" },
    ]);
    const some = await OrderedPaymentMethod.on(fake).where((pm) => pm.kind.in(["card"])).all();
    expect(some.map((pm) => pm.id).sort()).toEqual([1, 2]);
  });

  test("a value outside the declared list is refused at the door", () => {
    expect(() => OrderedPaymentMethod.where((pm) => pm.kind.gt("bogus" as "card"))).toThrow(
      /"bogus" is not one of the declared literals of "kind" \(card, bank\)/,
    );
  });

  test("min/max over a declaration-ordered column are refused", async () => {
    const fake = new FakeAdapter(seed(), { models: [OrderedPaymentMethod] });
    // builder misuse throws at the call, like every other pick
    expect(() => OrderedPaymentMethod.on(fake).min((pm) => pm.kind)).toThrow(
      /min over "kind" is refused: the column declares its order/,
    );
    expect(() =>
      OrderedPaymentMethod.on(fake)
        .groupBy((pm) => pm.status)
        .aggregate((g) => ({ top: g.max((pm) => pm.kind) })),
    ).toThrow(/max over "kind" is refused/);
  });

  test("min/max are refused through a plural path and in an aggregate preload too", async () => {
    const fake = new FakeAdapter(seed(), { models: [Holder, OrderedPaymentMethod] });
    expect(() => Holder.on(fake).where((h) => h.methods.min((pm) => pm.kind).gt("card"))).toThrow(
      /min over "kind" is refused: the column declares its order/,
    );
    await expect(
      Holder.on(fake)
        .includes({ methods: Preload.aggregate(OrderedPaymentMethod, (p) => p.max((pm) => pm.kind)) })
        .all(),
    ).rejects.toThrow(/max over "kind" is refused/);
  });

  test("through a singular path: order and gt/lt lower through among inside the select, eq stays by value", async () => {
    // A declaration-ordered column reached through a path is a scalar
    // select; the derivation pushes inside it (one row, the same value),
    // so the path orders and compares by position like the own column.
    const fake = new FakeAdapter(seed(), { models: [OrderedCharge, OrderedPaymentMethod] });
    const ordered = await OrderedCharge.on(fake)
      .order((c) => c.paymentMethod.kind, "desc")
      .order((c) => c.id)
      .all();
    expect(ordered.map((c) => c.id)).toEqual([3, 1, 2]);
    const entry = (fake.calls.at(-1) as any).query.order[0];
    expect(entry.operand.scalar.select.operand.derived).toMatchObject({
      name: "orm.list.among",
      args: { list: ["card", "bank"] },
      kind: "int32",
    });
    const after = await OrderedCharge.on(fake).where((c) => c.paymentMethod.kind.gt("card")).all();
    expect(after.map((c) => c.id)).toEqual([3]);
    const cards = await OrderedCharge.on(fake)
      .where((c) => c.paymentMethod.kind.eq("card"))
      .all();
    expect(cards.map((c) => c.id).sort()).toEqual([1, 2]);
  });

  test("NULLs: UNKNOWN under gt, placed by the dialect under order", async () => {
    const notes = [
      { id: 1, subject_type: "User", subject_id: 1, body: "a" },
      { id: 2, subject_type: null, subject_id: null, body: "b" },
      { id: 3, subject_type: "PaymentMethod", subject_id: 1, body: "c" },
    ];
    const pg = new FakeAdapter({ notes }, { models: [OrderedNote] });
    expect((await OrderedNote.on(pg).order((n) => n.subjectType).all()).map((n) => n.id)).toEqual(
      [3, 1, 2],
    );
    const sqlite = new FakeAdapter({ notes }, { models: [OrderedNote], dialect: "sqlite" });
    expect(
      (await OrderedNote.on(sqlite).order((n) => n.subjectType).all()).map((n) => n.id),
    ).toEqual([2, 3, 1]);
    const after = await OrderedNote.on(pg)
      .where((n) => n.subjectType.gt("PaymentMethod"))
      .all();
    expect(after.map((n) => n.id)).toEqual([1]);
    const notAfter = await OrderedNote.on(pg)
      .where((n) => Model.not(n.subjectType.gt("PaymentMethod")))
      .all();
    expect(notAfter.map((n) => n.id)).toEqual([3]);
  });
});
