import type { ExpressionBuilder, Sql, SqlBool } from "kysely";
import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Condition from "../../src/model/Condition.js";
import Column from "../../src/model/Column.js";
import { PaymentMethod, User } from "../helpers/models.js";
import type { TestDatabase } from "../helpers/registry.js";

// Forwarded native predicates: the callback's type comes from the REGISTERED
// adapter's queryTypes entry for the named table (the same projection that
// types `.query`/`.filter`), and `where` checks the declared table against
// the relation's. The pre-registration error surface is pinned in
// tests/registry/unregistered.

describe("Condition.native types", () => {
  test("the callback is typed by the registered adapter's entry for the table", () => {
    void Condition.native("payment_methods", (eb, sqlTag) => {
      expectTypeOf(eb).toEqualTypeOf<
        ExpressionBuilder<TestDatabase, "payment_methods">
      >();
      // the adapter's raw-SQL surface rides along
      expectTypeOf(sqlTag).toEqualTypeOf<Sql>();
      return eb("charges_count", ">", 1);
    });
  });

  test("an unknown table is refused by where and by the builder, not by the call itself", () => {
    // listing the schema's tables here would be circular in a scope of a
    // model whose table the schema derives (Adapter.NativeTables)
    const raw = Condition.native("nope", (_eb, sql) => sql<SqlBool>`true`);
    // @ts-expect-error — the relation is over another table
    void PaymentMethod.where(raw);
    // @ts-expect-error — a table the schema lacks has no columns
    void Condition.native("nope", (eb) => eb("id", ">", 1));
    // @ts-expect-error — a predicate returns an expression
    void Condition.native("payment_methods", () => {});
  });

  test("columns are checked in DB space by the adapter's own builder", () => {
    // @ts-expect-error — chargesCount is the MODEL-space name; the callback speaks snake_case
    void Condition.native("payment_methods", (eb) => eb("chargesCount", ">", 1));
  });

  test("where checks the native's table against the relation's", () => {
    void PaymentMethod.where(
      Condition.native("payment_methods", (eb) => eb("charges_count", ">", 1)),
    );
    // ...on chained relations too
    void PaymentMethod.cards().where(
      Condition.native("payment_methods", (eb) => eb("charges_count", ">", 1)),
    );
    // @ts-expect-error — a users-table predicate cannot filter payment_methods
    void PaymentMethod.where(Condition.native("users", (eb) => eb("id", ">", 1)));
    // @ts-expect-error — the same check at the static entry point
    void User.where(Condition.native("payment_methods", (eb) => eb("charges_count", ">", 1)));
  });

  test("a scope body's q carries the concrete table, so natives type in place", () => {
    void Model.define("Fts", "payment_methods", { id: Column.Int32 }).scope({
      heavy: (q) =>
        q.where(
          Condition.native(
            "payment_methods",
            (_eb, sql) => sql<SqlBool>`charges_count > ${5}`,
          ),
        ),
      // @ts-expect-error — a wrong table is refused inside the definition chain too
      wrong: (q) => q.where(Condition.native("users", (eb) => eb("id", ">", 1))),
    });
  });

  test("native exprs compose under the combinators as WhereExpr", () => {
    void PaymentMethod.where((pm) =>
      Model.or(
        pm.kind.eq("card"),
        Condition.native(
          "payment_methods",
          (_eb, sql) => sql<SqlBool>`charges_count > ${5}`,
        ),
      ),
    );
    void PaymentMethod.where(() =>
      Model.not(
        Condition.native("payment_methods", (eb) => eb("charges_count", ">", 5)),
      ),
    );
  });
});
