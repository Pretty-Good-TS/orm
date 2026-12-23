import { Schema } from "effect";
import { Association, Column, Model } from "../../../src/index.js";
import type { KyselyAdapter } from "../../../src/adapters/kysely.js";

// The json equality capability, NEGATIVE half. SQLite stores json as text
// and compares bytes, so whole-value equality on a json column is refused
// at compile time unless the developer declares `canonicalJson` (the
// positive half is ../json-canonical). isNull stays. tsc fails on an unused
// `@ts-expect-error`, so a vacuous pass is impossible.

interface SqliteDatabase {
  docs: { id: number; data: string | null };
  details: { id: number; doc_id: number; extra: string };
}

declare module "../../../src/index.js" {
  interface Registry {
    adapter: KyselyAdapter<SqliteDatabase, "sqlite">;
  }
}

class Detail extends Model.define("Detail", "details", {
  id: Column.Int32,
  docId: Column.Int32,
  extra: Column.Json(Schema.Json),
})
  .associations(
    (Base) =>
      class extends Base {
        doc = Association.belongsTo(Doc);
      },
  )
  .base() {}

class Doc extends Model.define("Doc", "docs", {
  id: Column.Int32,
  data: Column.Nullable(Column.Json(Schema.Struct({ a: Schema.Number }))),
})
  .associations(
    (Base) =>
      class extends Base {
        detail = Association.hasOne(Detail, { inverse: (d) => d.doc });
      },
  )
  .base() {}

// Storage and null tests are available on every dialect.
void Doc.where((d) => d.data.isNull());
void Doc.where({ data: null });

// eq/neq/in return Orm.TypeError instead of a where expression, so the
// refusal surfaces where the expression is consumed: the callback's return.
// @ts-expect-error eq is refused: this dialect stores json as text
void Doc.where((d) => d.data.eq({ a: 1 }));
// @ts-expect-error neq likewise
void Doc.where((d) => d.data.neq({ a: 1 }));
// @ts-expect-error in likewise
void Doc.where((d) => d.data.in([{ a: 1 }]));
// @ts-expect-error grouping by a json key needs value equality (the pick floor)
void Doc.groupBy((d) => d.data);
// @ts-expect-error distinct returns Orm.TypeError, which has no `all`
void Doc.select((d) => ({ data: d.data })).distinct().all();
// @ts-expect-error a json column reached through a singular path is gated the same way
void Doc.where((d) => d.detail.extra.eq({ a: 1 }));

// One target of a polymorphic member, by layout (polymorphic-narrowing.md):
// a json reference is one json column, read under the same capability.
class Owner extends Model.define("Owner", "owners", { id: Column.Int32, name: Column.String }).base() {}
class Tag extends Model.define("Tag", "tags", {
  id: Column.Int32,
  jsonRef: Column.Nullable(Column.PolymorphicRef.json(() => [Owner])),
  textRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [Owner])),
  picked: Column.PolymorphicRef.json(() => [Owner]),
  ...Column.PolymorphicRef.columns({ pairType: "type", pairId: "id" }, () => [Owner]),
})
  .associations(
    (Base) =>
      class extends Base {
        json = Association.belongsTo.polymorphic([Owner]);
        text = Association.belongsTo.polymorphic([Owner]);
        pair = Association.belongsTo.polymorphic([Owner]);
        other = Association.belongsTo.polymorphic([Owner], { ref: () => this.picked });
      },
  )
  .base() {}
class Pin extends Model.define("Pin", "pins", { id: Column.Int32, tagId: Column.Int32 })
  .associations(
    (Base) =>
      class extends Base {
        tag = Association.belongsTo(Tag);
      },
  )
  .base() {}
void Tag.where((t) => t.text.is(Owner).some());
void Tag.where((t) => t.pair.is(Owner).some());
void Pin.order((p) => p.tag.text.is(Owner).name);
// @ts-expect-error the json reference cannot be compared here
void Tag.where((t) => t.json.is(Owner).some());
// @ts-expect-error nor through a column the member picked
void Tag.where((t) => t.other.is(Owner).some());
// @ts-expect-error nor further along a path
void Pin.order((p) => p.tag.json.is(Owner).name);
