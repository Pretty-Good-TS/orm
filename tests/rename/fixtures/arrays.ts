import Model from "../../../src/Model.js";
import Association from "../../../src/model/Association.js";
import Column from "../../../src/model/Column.js";

// An array column and every kind of site that names it (array-columns.md).

export class Shelf extends Model.define("RenameShelf", "shelves", {
  id: Column.Int32,
  labels: Column.Array(Column.Literal("new", "used")),
}).base() {}

export class Slot extends Model.define("RenameSlot", "slots", {
  id: Column.Int32,
  shelfId: Column.Int32.pipe(Column.foreignKey(() => Shelf)),
})
  .associations(
    (Base) =>
      class extends Base {
        shelf = Association.belongsTo(Shelf);
      },
  )
  .base() {}

void Shelf.where({ labels: ["new"] });
void Shelf.where((s) => s.labels.has("new"));
void Shelf.order((s) => s.labels.length());
void Shelf.select((s) => ({ used: Column.Array.has(s.labels, { value: "used" }) }));
void Slot.where((s) => s.shelf.labels.at(0).eq("new"));
void Shelf.create({ id: 1, labels: [] });
void Shelf.where({ id: 1 }).updateAll({ labels: ["used"] });
export const read = async () => {
  const shelf = (await Shelf.where({ labels: ["used"] }).first())!;
  return [shelf.labels[0], shelf.toJSON().labels];
};
