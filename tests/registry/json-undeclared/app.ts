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
