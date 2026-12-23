import { Association, Column, Model } from "../../../src/index.js";
import { Note } from "./Note.js";

export class Owner extends Model.define("Owner", "owners", {
  id: Column.Int64.number.pipe(Column.generated),
  role: Column.Literal("a", "b"),
  managerId: Column.Nullable(Column.Int64.number.pipe(Column.foreignKey(Model.self))),
})
  .associations(
    (Base) =>
      class extends Base {
        note = Association.hasOne(Note, { inverse: (n) => n.subject });
        notes = Association.hasMany(Note.order((n) => n.position), { inverse: (n) => n.author });
        manager = Association.belongsTo(Owner);
        reports = Association.hasMany(Owner, { inverse: (o) => o.manager });
      },
  )
  .scope({ a: (q) => q.where((o) => o.role.in(["a"])) })
  .base() {}
