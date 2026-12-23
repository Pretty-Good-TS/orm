import { Association, Column, Model } from "../../../src/index.js";
import { Owner } from "./Owner.js";

export class Note extends Model.define("Note", "notes", {
  id: Column.Int64.number.pipe(Column.generated),
  subjectId: Column.Int64.number.pipe(Column.foreignKey(() => Owner)),
  authorId: Column.Int64.number.pipe(Column.foreignKey(() => Owner)),
  position: Column.Int32,
})
  .associations(
    (Base) =>
      class extends Base {
        subject = Association.belongsTo(Owner);
        author = Association.belongsTo(Owner);
      },
  )
  .scope({ top: (q) => q.where((n) => n.position.eq(1)) })
  .base() {}
