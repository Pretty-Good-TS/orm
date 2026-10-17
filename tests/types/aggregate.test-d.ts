import { describe, expectTypeOf, test } from "vitest";
import Column from "../../src/model/Column.js";
import { PaymentMethod, Profile, User } from "../helpers/models.js";
import Orm from "../../src/Orm.js";

// Aggregation types (aggregation.md): whole-relation verbs terminate the
// chain with SQL's empty-set semantics in the return type; groupBy alone
// keeps records — a RecordTuple.Map of buckets whose lookups NARROW by the
// key; `aggregate` is the world switch to aggregates-only group rows.

describe("whole-relation aggregate types", () => {
  test("sum/avg are numeric and nullable; count stays a plain number", () => {
    expectTypeOf(PaymentMethod.sum((pm) => pm.chargesCount)).toEqualTypeOf<
      Orm.EffectPromise<number | null, Orm.ReadError>
    >();
    expectTypeOf(PaymentMethod.avg((pm) => pm.chargesCount)).toEqualTypeOf<
      Orm.EffectPromise<number | null, Orm.ReadError>
    >();
    expectTypeOf(PaymentMethod.count()).toEqualTypeOf<Orm.EffectPromise<number, Orm.Failure>>();
    // scopes compose before aggregating
    expectTypeOf(PaymentMethod.cards().sum((pm) => pm.chargesCount)).toEqualTypeOf<
      Orm.EffectPromise<number | null, Orm.ReadError>
    >();
  });

  test("sum/avg picks are constrained to numeric columns", () => {
    // @ts-expect-error — kind is a string-literal column
    void PaymentMethod.sum((pm) => pm.kind);
    // @ts-expect-error — associations cannot aggregate
    void User.sum((u) => u.paymentMethods);
  });

  test("min/max return values from the column's own domain, nullable", () => {
    expectTypeOf(PaymentMethod.max((pm) => pm.status)).toEqualTypeOf<
      Orm.EffectPromise<"ok" | "expired" | null, Orm.ReadError>
    >();
    expectTypeOf(PaymentMethod.min((pm) => pm.chargesCount)).toEqualTypeOf<
      Orm.EffectPromise<number | null, Orm.ReadError>
    >();
    // a nullable column's null collapses into the empty-set null
    expectTypeOf(Profile.max((p) => p.bio)).toEqualTypeOf<Orm.EffectPromise<string | null, Orm.ReadError>>();
  });
});

describe("bucket types", () => {
  test("bare literal keys narrow the bucket's records", async () => {
    const groups = await PaymentMethod.groupBy((pm) => pm.kind).all();
    const cards = groups.get("card");
    expectTypeOf(cards![0]!.kind).toEqualTypeOf<Column.Branded<"card", "text">>();
    expectTypeOf(groups.get("bank")![0]!.kind).toEqualTypeOf<Column.Branded<"bank", "text">>();
    // @ts-expect-error — only declared key values look up
    groups.get("wallet");
  });

  test("narrowing composes with scope narrows", async () => {
    const groups = await PaymentMethod.ok().groupBy((pm) => pm.kind).all();
    const cards = groups.get("card")!;
    expectTypeOf(cards[0]!.kind).toEqualTypeOf<Column.Branded<"card", "text">>();
    expectTypeOf(cards[0]!.status).toEqualTypeOf<Column.Branded<"ok", "text">>();
  });

  test("tuple picks key positionally and narrow every literal component", async () => {
    const groups = await PaymentMethod.groupBy((pm) => [pm.kind, pm.status]).all();
    const bucket = groups.get(["card", "ok"]);
    expectTypeOf(bucket![0]!.kind).toEqualTypeOf<Column.Branded<"card", "text">>();
    expectTypeOf(bucket![0]!.status).toEqualTypeOf<Column.Branded<"ok", "text">>();
  });

  test("object picks are the named form; the ref (not the alias) narrows", async () => {
    const groups = await PaymentMethod.groupBy((pm) => ({ k: pm.kind })).all();
    const bucket = groups.get({ k: "bank" });
    expectTypeOf(bucket![0]!.kind).toEqualTypeOf<Column.Branded<"bank", "text">>();
  });

  test("non-literal keys collapse to one uniform pair — no narrowing", async () => {
    const groups = await User.groupBy((u) => u.email).all();
    const bucket = groups.get("a@x.com");
    expectTypeOf(bucket![0]!.email).toEqualTypeOf<Column.Branded<string, "text">>();
    expectTypeOf(bucket![0]!.role).toEqualTypeOf<Column.Branded<"admin" | "member", "text">>();
  });

  test("group keys are column refs only", () => {
    // @ts-expect-error — an association member cannot key a group
    void User.groupBy((u) => u.paymentMethods);
    // @ts-expect-error — nor inside a composite pick
    void User.groupBy((u) => [u.role, u.paymentMethods]);
  });
});

describe("aggregate (the world switch) types", () => {
  test("group rows are typed data keyed by the plain key union", async () => {
    const rows = await PaymentMethod.groupBy((pm) => pm.kind)
      .aggregate((g) => ({ n: g.count(), total: g.sum((pm) => pm.chargesCount) }))
      .having((g) => g.count().gte(2))
      .all();
    const card = rows.get("card");
    expectTypeOf(card!.n).toEqualTypeOf<number>();
    expectTypeOf(card!.total).toEqualTypeOf<number | null>();
    // @ts-expect-error — only declared key values look up
    rows.get("wallet");
  });

  test("min/max entries carry the column's domain", async () => {
    const rows = await PaymentMethod.groupBy((pm) => pm.kind)
      .aggregate((g) => ({ worst: g.max((pm) => pm.status) }))
      .all();
    expectTypeOf(rows.get("card")!.worst).toEqualTypeOf<"ok" | "expired" | null>();
  });

  test("the fork is in the return type — no record verbs on either side", () => {
    const grouped = PaymentMethod.groupBy((pm) => pm.kind);
    // @ts-expect-error — buckets/aggregates only; grouping is not a filter
    grouped.where;
    // @ts-expect-error — having belongs to aggregate-space
    grouped.having;
    const aggregated = grouped.aggregate((g) => ({ n: g.count() }));
    // @ts-expect-error — group rows are not records
    aggregated.first;
    // @ts-expect-error — includes is a record concept
    aggregated.includes;
  });

  test("having compares aggregates, typed by the aggregate's value", () => {
    void PaymentMethod.groupBy((pm) => pm.kind)
      .aggregate((g) => ({ n: g.count() }))
      // @ts-expect-error — count is a number; strings don't compare
      .having((g) => g.count().gte("2"));
    void PaymentMethod.groupBy((pm) => pm.kind)
      .aggregate((g) => ({ n: g.count() }))
      // @ts-expect-error — sum picks stay numeric in having too
      .having((g) => g.sum((pm) => pm.status).gt(1));
  });
});
