import { Column, Model } from "../../../src/index.js";

// A second model over the owners table, with a column Owner does not declare.
export class Boss extends Model.define("Boss", "owners", {
  id: Column.Int64.number.pipe(Column.generated),
  budget: Column.Int32,
})
  .scope({ funded: (q) => q.where((b) => b.budget.gt(0)) })
  .base() {}
