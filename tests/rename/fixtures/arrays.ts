import Model from "../../../src/Model.js";
import Association from "../../../src/model/Association.js";
import Column from "../../../src/model/Column.js";
import Preload from "../../../src/model/Preload.js";

// An array column and every kind of site that names it (array-columns.md).

export class Shelf extends Model.define("RenameShelf", "shelves", {
  id: Column.Int32,
  labels: Column.Array(Column.Literal("new", "used")),
})
  .associations(
    (Base) =>
      class extends Base {
        slots = Association.hasMany(Slot, { inverse: (s) => s.shelf });
      },
  )
  .base() {}

export class Slot extends Model.define("RenameSlot", "slots", {
  id: Column.Int32,
  shelfId: Column.Int32.pipe(Column.foreignKey(() => Shelf)),
  code: Column.String,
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
void Shelf.where((s) => s.labels.some((label) => label.eq("new")));
void Shelf.where((s) => s.labels.append("used").has("new"));
void Shelf.order((s) => s.labels.max());
void Shelf.where((s) => s.slots.pluck((slot) => slot.code).has("a"));
void Shelf.where((s) => s.slots.pluck((k) => k.code, (f) => f.code.neq("x"), { order: [(t) => t.code] }).has("a"));
void Shelf.select((s) => ({ codes: s.slots.pluck((o) => o.id, { order: [(o) => o.code, "desc"] }) }));
void Slot.groupBy((s) => s.shelfId)
  .aggregate((g) => ({ codes: g.pluck((s) => s.code, { distinct: true }) }))
  .having((g) => g.pluck((h) => h.code).has("a"));
void Slot.pluck((s) => s.id, { order: [(w) => w.code] });
export const codes = async () => {
  const shelf = (await Shelf.includes({
    slots: Preload.aggregate(Slot, (p) => p.pluck((d) => d.code, { order: [(e) => e.code, "desc"] })),
  }).first())!;
  return shelf.slots.pluck((a) => a.code, { order: [(b) => b.code, "desc"] });
};
void Shelf.create({ id: 1, labels: [] });
void Shelf.where({ id: 1 }).updateAll({ labels: ["used"] });
export const read = async () => {
  const shelf = (await Shelf.where({ labels: ["used"] }).first())!;
  return [shelf.labels[0], shelf.toJSON().labels];
};
