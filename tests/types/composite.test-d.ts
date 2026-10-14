import { describe, expectTypeOf, test } from "vitest";
import { Schema } from "effect";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import type { WhereExpr } from "../../src/model/Relation.js";
import { PaymentMethod } from "../helpers/models.js";

class Doc extends Model.define("Doc", "docs", {
  id: Column.Int32,
  at: Column.Instant,
  data: Column.Json(Schema.Struct({ weight: Schema.Number })),
  kind: Column.Literal("x", "y").pipe(Column.declarationOrder),
}).base() {}

describe("Condition.composite types", () => {
  test("values are typed per position as the component's untagged type; in takes rows", () => {
    void PaymentMethod.where((pm) => {
      const where = Condition.composite(pm.chargesCount, pm.kind).lt([5, "card"]);
      expectTypeOf(where).toEqualTypeOf<WhereExpr>();
      return where;
    });
    void PaymentMethod.where((pm) => Condition.composite(pm.chargesCount, pm.id).in([[5, 3], [4, 9]]));
    void PaymentMethod.where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1]));
    void PaymentMethod.where((pm) => Condition.composite(pm.user.email, pm.id).gte(["b", 1]));
    void Doc.where((d) => Condition.composite(d.at, d.id).gt([Temporal.Instant.from("2026-01-01T00:00:00Z"), 1]));
    void Doc.where((d) => Condition.composite(d.data.at((f) => f.weight), d.id).gte([1.5, 1]));
    void Doc.where((d) => Condition.composite(d.kind, d.id).gt(["x", 1]));
    // @ts-expect-error positions are typed: a string is not a chargesCount
    void PaymentMethod.where((pm) => Condition.composite(pm.chargesCount, pm.kind).lt(["card", 5]));
    // @ts-expect-error a row, not a scalar
    void PaymentMethod.where((pm) => Condition.composite(pm.chargesCount, pm.id).lt(5));
    // @ts-expect-error a plain json column is not an orderable component
    void Doc.where((d) => Condition.composite(d.data, d.id).gt([{ weight: 1 }, 1]));
    // @ts-expect-error a count is a number, not text
    void PaymentMethod.where((pm) => Condition.composite(pm.charges.count(), pm.id).gt(["1", 1]));
  });
});
