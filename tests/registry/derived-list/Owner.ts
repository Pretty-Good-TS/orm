import type { Expression, SqlBool } from "kysely";
import { Association, Column, Condition, Model } from "../../../src/index.js";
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
  .scope({
    // raw SQL: the predicate reads no column type
    raw: (q) => q.where(Condition.native("owners", (_eb, sql) => sql<SqlBool>`lower(owners.role) = ${"a"}`)),
    withArgument: (q) => (zone: string) =>
      q.where(Condition.native("owners", (_eb, sql) => sql<SqlBool>`now() at time zone ${zone} > now()`)),
    // the builder over the model's own columns: the return type is written,
    // so the body is checked once the class is known
    built: (q) =>
      q.where(Condition.native("owners", (eb): Expression<SqlBool> => eb(eb.fn("lower", ["owners.role"]), "=", "a"))),
  })
  .base() {}
