import { Schema } from "effect";
import type { Kysely } from "kysely";
import { Association, Column, Model } from "../../../src/index.js";
import { KyselyAdapter } from "../../../src/adapters/kysely.js";

// The json equality capability, POSITIVE half on a byte-comparing dialect:
// the developer declares every json value in the database canonical text,
// and whole-value equality is offered again.

interface SqliteDatabase {
  docs: { id: number; data: string | null };
}

declare module "../../../src/index.js" {
  interface Registry {
    adapter: KyselyAdapter<SqliteDatabase, "sqlite", { canonicalJson: true }>;
  }
}

class Doc extends Model.define("Doc", "docs", {
  id: Column.Int32,
  data: Column.Nullable(Column.Json(Schema.Struct({ a: Schema.Number }))),
}).base() {}

declare const db: Kysely<SqliteDatabase>;
// The declaration is a construction option, typed by the third parameter.
const adapter: KyselyAdapter<SqliteDatabase, "sqlite", { canonicalJson: true }> =
  new KyselyAdapter(db, { dialect: "sqlite", canonicalJson: true });
void adapter;
// @ts-expect-error the option is the literal true or absent
void new KyselyAdapter(db, { dialect: "sqlite", canonicalJson: false });

void Doc.where((d) => d.data.eq({ a: 1 }));
void Doc.where((d) => d.data.in([{ a: 1 }]));
void Doc.groupBy((d) => d.data);
void Doc.select((d) => ({ data: d.data })).distinct().all();

// One target of a polymorphic member, by layout (polymorphic-narrowing.md):
// every layout is read, as without the declaration (../json-undeclared).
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
void Tag.where((t) => t.json.is(Owner).some());
void Tag.where((t) => t.other.is(Owner).name.eq("x"));
void Pin.order((p) => p.tag.json.is(Owner).name);
