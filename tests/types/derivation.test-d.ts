import type { Expression, ExpressionBuilder, Sql } from "kysely";
import { describe, expectTypeOf, test } from "vitest";
import { KyselyAdapter, type NativeExpression } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import type { DerivedRef, OpaqueWhereExpr, WhereExpr } from "../../src/model/Relation.js";
import type Adapter from "../../src/query/Adapter.js";
import { Charge, PaymentMethod } from "../helpers/models.js";

describe("Derivation.define types", () => {
  const twice = Derivation.define("test.twice", [Column.Int32, Column.Int64.number])<{
    by: number;
  }>((value, args, output) => {
    expectTypeOf(value).toEqualTypeOf<
      Column.Branded<number, "int32"> | Column.Branded<number, "int64">
    >();
    expectTypeOf(args).toEqualTypeOf<{ by: number }>();
    expectTypeOf(output).toEqualTypeOf<Column.Any>();
    return value;
  }).output(Column.Int64.number);

  test("a pending definition is not applicable; output makes it so", () => {
    const pending = Derivation.define("test.pending", Column.String)<{ n: number }>((v) => v);
    // @ts-expect-error not applicable before output
    pending(PaymentMethod.where((pm) => pm.kind) as never, { n: 1 });
    expectTypeOf(pending.output(Column.Int32)).toBeFunction();
    expectTypeOf(twice.output).toEqualTypeOf<typeof Column.Int64.number>();
  });

  test("the application is typed by the input and output columns", () => {
    void Charge.where((c) => {
      const ref = twice(c.amount, { by: 2 });
      expectTypeOf(ref).toEqualTypeOf<DerivedRef<Column.Branded<number, "int64">>>();
      expectTypeOf(ref.gt(1)).toEqualTypeOf<WhereExpr>();
      expectTypeOf(twice(ref, { by: 3 })).toEqualTypeOf<
        DerivedRef<Column.Branded<number, "int64">>
      >();
      return ref.isNull();
    });
    void PaymentMethod.where((pm) => {
      // @ts-expect-error kind is a string column
      return twice(pm.kind, { by: 2 }).gt(1);
    });
    class Reading extends Model.define("Reading", "readings", {
      id: Column.Int32,
      value: Column.Float64,
    }).base() {}
    void Reading.where((r) => {
      // @ts-expect-error a float64 ref is outside int32 | int64, by brand
      return twice(r.value, { by: 2 }).gt(1);
    });
  });

  test("a scalar input yields a scalar-rooted ref", () => {
    void PaymentMethod.where((pm) => {
      const ref = twice(pm.charges.count(), { by: 2 });
      expectTypeOf(ref).toEqualTypeOf<DerivedRef<Column.Branded<number, "int64">, "scalar">>();
      return ref.gte(2);
    });
  });

  test("an argument-less definition applies with one argument", () => {
    const negate = Derivation.define("test.negate", Column.Int32)<Record<string, never>>(
      (v) => -v,
    ).output(Column.Int32);
    void Charge.where((c) => negate(c.amount).lt(0));
  });

  test("without evaluate the definition is opaque and its comparisons carry the brand", () => {
    const upper = Derivation.define("test.upper", Column.String)<Record<string, never>>().output(
      Column.String,
    );
    expectTypeOf(upper).toExtend<
      Derivation.Defined<
        Record<string, never>,
        Column.Branded<string, "text">,
        typeof Column.String,
        true
      >
    >();
    void PaymentMethod.where((pm) => {
      const where = upper(pm.kind).eq("CARD");
      expectTypeOf(where).toExtend<WhereExpr & OpaqueWhereExpr>();
      return where;
    });
    void PaymentMethod.where((pm) => {
      // a transparent definition's comparisons carry no opacity brand
      expectTypeOf(twice(pm.chargesCount, { by: 1 }).eq(1)).not.toExtend<OpaqueWhereExpr>();
      return twice(pm.chargesCount, { by: 1 }).eq(1);
    });
  });

  test("core's among is applicable with an int32 output", () => {
    expectTypeOf(Derivation.among.output).toEqualTypeOf<typeof Column.Int32>();
    void PaymentMethod.where((pm) => Derivation.among(pm.kind, { list: ["card", "bank"] }).gt(0));
  });
});

describe("KyselyAdapter.Derivation types", () => {
  const twice = Derivation.define("test.twice", Column.Int32)<{ by: number }>((v) => v).output(
    Column.Int64.number,
  );

  test("the binding infers args, receives the kind, and types the child", () => {
    const binding = KyselyAdapter.Derivation.define(twice, (args, kind) => (of) => (eb, sqlTag) => {
      expectTypeOf(args).toEqualTypeOf<{ by: number }>();
      expectTypeOf(kind).toEqualTypeOf<Column.Kind>(); // adapter side: kinds are its vocabulary
      expectTypeOf(eb).toEqualTypeOf<ExpressionBuilder<any, any>>();
      expectTypeOf(sqlTag).toEqualTypeOf<Sql>();
      expectTypeOf(of(eb, sqlTag)).toEqualTypeOf<Expression<any>>();
      return of(eb, sqlTag);
    });
    expectTypeOf(binding).toEqualTypeOf<
      Adapter.Derivations.Binding<NativeExpression<any, any>>
    >();
  });

  test("a plugin carrying bindings mounts on the adapter's plugins option", () => {
    const binding = KyselyAdapter.Derivation.define(twice, () => (of) => of);
    void ({
      dialect: "postgres",
      plugins: [{ name: "x", derivations: [binding] }],
    } satisfies KyselyAdapter.Options<"postgres">);
  });
});

describe("Derivation.startOf types", () => {
  class Visit extends Model.define("Visit", "visits", {
    id: Column.Int32,
    at: Column.Instant,
    endedAt: Column.Nullable(Column.Instant),
    onDay: Column.PlainDate,
    wall: Column.PlainDateTime,
  }).base() {}

  test("an instant ref in, an instant ref out", () => {
    void Visit.where((v) => {
      const ref = Derivation.startOf(v.at, { unit: "day", timeZone: "America/Chicago" });
      expectTypeOf(ref).toEqualTypeOf<DerivedRef<Column.Branded<Temporal.Instant, "instant">>>();
      void Derivation.startOf(v.endedAt, { unit: "week", timeZone: "UTC" });
      return ref.gte(Temporal.Instant.from("2026-01-01T00:00:00Z"));
    });
    expectTypeOf(Derivation.startOf.output).toEqualTypeOf<typeof Column.Instant>();
  });

  test("a ref that is not an instant is a type error", () => {
    void Visit.where((v) => {
      // @ts-expect-error a date has no zone to truncate in
      void Derivation.startOf(v.onDay, { unit: "day", timeZone: "UTC" });
      // @ts-expect-error neither has a wall-clock timestamp
      void Derivation.startOf(v.wall, { unit: "day", timeZone: "UTC" });
      // @ts-expect-error nor a number
      return Derivation.startOf(v.id, { unit: "day", timeZone: "UTC" }).isNull();
    });
  });

  test("the unit is one of five, and the zone is required", () => {
    void Visit.where((v) => {
      // @ts-expect-error not a unit
      void Derivation.startOf(v.at, { unit: "quarter", timeZone: "UTC" });
      // @ts-expect-error there is no default zone
      void Derivation.startOf(v.at, { unit: "day" });
      // @ts-expect-error the arguments are required
      void Derivation.startOf(v.at);
      return v.id.eq(1);
    });
  });
});
