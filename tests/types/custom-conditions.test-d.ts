import type { Expression, ExpressionBuilder, Sql, SqlBool } from "kysely";
import { describe, expectTypeOf, test } from "vitest";
import Condition from "../../src/model/Condition.js";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Adapter from "../../src/query/Adapter.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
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

  test("the mount entry (Adapter.Base plugins) takes bindings, not bare definitions", () => {
    type Options = Omit<NonNullable<ConstructorParameters<typeof KyselyAdapter>[1]>, "dialect">;
    const binding = KyselyAdapter.Condition.custom(
      chargesAbove,
      (args) => (_eb, sqlTag) => sqlTag<SqlBool>`charges_count > ${args.min}`
    );
    expectTypeOf({
      plugins: [{ name: "geo", conditions: [binding] }],
    } as const).toExtend<Options>();
    const bad: Options = {
      plugins: [
        // @ts-expect-error — mount the BINDING
        // (KyselyAdapter.Condition.custom output), never the bare
        // definition (the union-typed PluginEntry reports at the entry)
        {
          name: "geo",
          conditions: [chargesAbove],
        },
      ],
    };
    void bad;
  });

  test("plain middleware mounts anywhere; a foreign-adapter binding is refused", () => {
    type Options = Omit<NonNullable<ConstructorParameters<typeof KyselyAdapter>[1]>, "dialect">;
    // A P-free plugin (statement middleware, capability contributions) is
    // Plugin<any> — mountable on any adapter.
    expectTypeOf({
      plugins: [lowerUncorrelatedSubqueries()],
    }).toExtend<Options>();
    // The function form: defaults in, the whole stack out.
    expectTypeOf({
      plugins: (defaults: readonly Adapter.Plugin[]) => defaults,
    }).toExtend<Options>();
    // A binding compiled for ANOTHER adapter's predicate form does not fit
    // this adapter's constructor.
    const foreign = Adapter.Conditions.binder<string>().custom(
      chargesAbove,
      ({ min }) => `charges_count > ${min}`
    );
    const alien: Options = {
      plugins: [
        // @ts-expect-error — the binding's predicate form is another
        // adapter's, not this one's (the union-typed PluginEntry reports
        // at the entry)
        {
          name: "alien",
          conditions: [foreign],
        },
      ],
    };
    void alien;
  });
});
