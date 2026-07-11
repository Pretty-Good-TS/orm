import type { Expression, ExpressionBuilder, Sql, SqlBool } from "kysely";
import { describe, expectTypeOf, test } from "vitest";
import Condition from "../../src/model/Condition.js";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import type { CustomWhereExpr } from "../../src/model/Relation.js";
import { PaymentMethod } from "../helpers/models.js";

describe("Condition.custom types", () => {
  const chargesAbove = Condition.custom("test.chargesAbove")<{
    min: number;
  }>({
    matches: (row, args) => {
      // The evaluator sees the DB row (open, unknown-valued) and the
      // declared args exactly.
      expectTypeOf(row).toEqualTypeOf<{
        readonly [column: string]: unknown;
      }>();
      expectTypeOf(args).toEqualTypeOf<{ min: number }>();
      return typeof row.charges_count === "number"
        ? row.charges_count > args.min
        : undefined;
    },
  });

  test("the declaration returns the typed constructor", () => {
    expectTypeOf(chargesAbove).toEqualTypeOf<
      Condition.Custom<{ min: number }>
    >();
    expectTypeOf(chargesAbove({ min: 5 })).toEqualTypeOf<CustomWhereExpr>();
  });

  test("args are checked at the constructor call", () => {
    // @ts-expect-error — missing key
    chargesAbove({});
    // @ts-expect-error — wrong type
    chargesAbove({ min: "5" });
    chargesAbove({
      min: 1,
      // @ts-expect-error — excess key
      extra: true,
    });
  });

  test("matches is optional; the args type still rides the definition", () => {
    // Without `matches` the constructor is the OPAQUE variant — statically.
    const opaque = Condition.custom("test.opaque")<{ id: number }>();
    expectTypeOf(opaque).toEqualTypeOf<Condition.Custom<{ id: number }, true>>();
    // @ts-expect-error — args still checked without matches
    opaque({ id: "1" });
  });

  test("where accepts the constructed value positionally", () => {
    void PaymentMethod.where(chargesAbove({ min: 5 }));
    void PaymentMethod.ok().where(chargesAbove({ min: 5 }));
  });

  test("the kysely binding infers args from the definition (curried: args → native predicate)", () => {
    const binding = KyselyAdapter.Condition.custom(chargesAbove, (args) => {
      expectTypeOf(args).toEqualTypeOf<{ min: number }>();
      // The inner function IS a native predicate — eb/sql typed by the
      // adapter's predicate form, contextually, with no annotation.
      return (eb, sqlTag) => {
        expectTypeOf(eb).toEqualTypeOf<ExpressionBuilder<any, any>>();
        expectTypeOf(sqlTag).toEqualTypeOf<Sql>();
        return sqlTag<SqlBool>`charges_count > ${args.min}`;
      };
    });
    expectTypeOf(binding).toEqualTypeOf<
      ReturnType<typeof KyselyAdapter.Condition.custom<{ min: number }>>
    >();
    KyselyAdapter.Condition.custom(chargesAbove, (args) => (_eb, sqlTag) =>
      // @ts-expect-error — args carry the DECLARED shape, nothing looser
      sqlTag<SqlBool>`charges_count > ${args.floor}`
    );
  });

  test("the mount option (from Adapter.Base) takes bindings, not bare definitions", () => {
    type Options = NonNullable<
      ConstructorParameters<typeof KyselyAdapter>[1]
    >;
    const binding = KyselyAdapter.Condition.custom(
      chargesAbove,
      (args) => (_eb, sqlTag) => sqlTag<SqlBool>`charges_count > ${args.min}`
    );
    expectTypeOf({
      conditions: { custom: [binding] },
    } as const).toExtend<Options>();
    const bad: Options = {
      // @ts-expect-error — mount the BINDING (KyselyAdapter.Condition.custom
      // output), never the bare definition
      conditions: { custom: [chargesAbove] },
    };
    void bad;
  });
});
