import { describe, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

class Account extends Model.define("Account", "accounts", { id: Column.Int32 }).base() {
  cards = Association.hasMany(Card, { foreignKey: (c) => c.holderId });
  one = Association.hasOne(Card, { foreignKey: (c) => c.holderId });
  // @ts-expect-error an association member is not a column
  bad1 = Association.hasMany(Card, { foreignKey: (c) => c.holder });
  // @ts-expect-error a method is not a column
  bad2 = Association.hasMany(Card, { foreignKey: (c) => c.describe });
  // @ts-expect-error not a key of the target
  bad3 = Association.hasMany(Card, { foreignKey: (c) => c.nope });
  // @ts-expect-error the string form is gone
  bad4 = Association.hasMany(Card, { foreignKey: "holder_id" });
}

class Card extends Model.define("Card", "cards", {
  id: Column.Int32,
  holderId: Column.Int32.pipe(Column.tag(() => Account)),
  otherId: Column.Int32.pipe(Column.tag(() => Other)),
  plainId: Column.Nullable(Column.Int32),
}).base() {
  holder = Association.belongsTo(Account, { foreignKey: () => this.holderId });
  loose = Association.belongsTo(Account, { foreignKey: () => this.plainId });
  // @ts-expect-error the picked column carries another model's tag
  wrong = Association.belongsTo(Account, { foreignKey: () => this.otherId });
  // @ts-expect-error an association member is not a column
  bad1 = Association.belongsTo(Account, { foreignKey: () => this.holder });
  // @ts-expect-error the own-side picker reads this, it takes no parameter
  bad2 = Association.belongsTo(Account, { foreignKey: (c) => c.holderId });
  // @ts-expect-error the string form is gone
  bad3 = Association.belongsTo(Account, { foreignKey: "holder_id" });
  describe() {
    return this.id;
  }
}

class Other extends Model.define("Other", "others", { id: Column.Int32 }).base() {}

describe("foreignKey pickers", () => {
  test("compile", () => {
    void [Account, Card, Other];
  });
});
