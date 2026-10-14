import { describe, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

// Inverse selectors: property accesses on the has side, belongsTo-only,
// wrong-kind picks error at the definition. See docs/implemented/inverse-associations.md.
describe("inverse declarations", () => {
  test("valid inverses: mutual and chained references across models", () => {
    class A extends Model.define("A", "as", { id: Column.Int32 }).base() {
      bs = Association.hasMany(B);
      c = Association.hasOne(C);
    }
    class B extends Model.define("B", "bs", { id: Column.Int32 }).base() {
      a = Association.belongsTo(A, { inverse: (a) => a.bs });
    }
    class C extends Model.define("C", "cs", { id: Column.Int32 }).base() {
      a = Association.belongsTo(A, { inverse: (a) => a.c });
    }
    void [A, B, C];
  });

  test("selecting a column or wrong-kind member errors at the definition", () => {
    class A extends Model.define("A", "as", {
      id: Column.Int32,
      email: Column.String,
    }).base() {
      bs = Association.hasMany(B);
      parent = Association.belongsTo(A);
    }
    class B extends Model.define("B", "bs", { id: Column.Int32 }).base() {
      // @ts-expect-error — email is a column, not a has-side association
      bad1 = Association.belongsTo(A, { inverse: (a) => a.email });
      // @ts-expect-error — a belongsTo member is not a valid inverse
      bad2 = Association.belongsTo(A, { inverse: (a) => a.parent });
      // @ts-expect-error — methods are not associations
      bad3 = Association.belongsTo(A, { inverse: (a) => a.toString });
    }
    void [A, B];
  });

  test("targets are the class itself — thunks are the runtime-only form", () => {
    class A extends Model.define("A", "as", { id: Column.Int32 }).base() {}
    class B extends Model.define("B", "bs", { id: Column.Int32 }).base() {
      // @ts-expect-error — pass the class, not a thunk (the babel transform
      // emits thunks; authored code doesn't write them)
      bad1 = Association.hasMany(() => A);
      // @ts-expect-error — same for belongsTo
      bad2 = Association.belongsTo(() => A);
      // @ts-expect-error — and for polymorphic target arrays
      bad3 = Association.belongsTo.polymorphic([() => A]);
    }
    void [A, B];
  });
});
