import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

// The single-column polymorphic layouts (delimited and json) with their
// has sides, shared by polymorphic-layouts.test.ts and
// include-plugins.test.ts. The columns layout lives on Note in models.ts.

export class Owner extends Model.define("Owner", "owners", {
  id: Column.Int32,
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        stickers = Association.hasMany(Sticker, { inverse: (s) => s.subject });
        badges = Association.hasMany(Badge, { inverse: (b) => b.subject });
      },
  )
  .base() {}

export class Widget extends Model.define("Widget", "widgets", {
  id: Column.String, // string ids: the delimited layout must not numify these
  label: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        stickers = Association.hasMany(Sticker, { inverse: (s) => s.subject });
        badges = Association.hasMany(Badge, { inverse: (b) => b.subject });
      },
  )
  .base() {}

export class Sticker extends Model.define("Sticker", "stickers", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [Owner, Widget])),
  label: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        subject = Association.belongsTo.polymorphic([Owner, Widget]);
      },
  )
  .scope({ starred: (q) => q.where((s) => s.label.like("%*%")) })
  .base() {}

export class Badge extends Model.define("Badge", "badges", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.json(() => [Owner, Widget])),
  label: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        subject = Association.belongsTo.polymorphic([Owner, Widget]);
      },
  )
  .base() {}

export class Ledger extends Model.define("Ledger", "ledgers", {
  id: Column.Int64.bigint,
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        badges = Association.hasMany(BigBadge, { inverse: (b) => b.subject });
      },
  )
  .base() {}

export class BigBadge extends Model.define("BigBadge", "big_badges", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.json(() => [Ledger, Owner])),
  label: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        subject = Association.belongsTo.polymorphic([Ledger, Owner]);
      },
  )
  .base() {}

export const polymorphicModels = [Owner, Widget, Sticker, Badge, Ledger, BigBadge];

export const polymorphicSeed = () => ({
  owners: [
    { id: 1, name: "a" },
    { id: 2, name: "b" },
  ],
  widgets: [{ id: "w-1", label: "widget one" }],
  stickers: [
    { id: 1, subject_ref: "Owner:1", label: "plain" },
    { id: 2, subject_ref: "Owner:1", label: "starred *" },
    { id: 3, subject_ref: "Widget:w-1", label: "on widget" },
    { id: 4, subject_ref: null, label: "orphan" },
  ],
  badges: [
    { id: 1, subject_ref: '{"id":1,"type":"Owner"}', label: "gold" },
    // stored with another key order: json compares by value, like jsonb
    { id: 2, subject_ref: '{"type": "Widget", "id": "w-1"}', label: "silver" },
    { id: 3, subject_ref: null, label: "unassigned" },
  ],
  // 2^53 + 1: a JSON number would round it, so the ref carries it as text
  ledgers: [{ id: 9007199254740993n, name: "L" }],
  big_badges: [
    { id: 1, subject_ref: '{"id":"9007199254740993","type":"Ledger"}', label: "gold" },
    { id: 2, subject_ref: '{"id":1,"type":"Owner"}', label: "silver" },
  ],
});
