import { Schema } from "effect";
import type { Kysely } from "kysely";
import { Column, Model } from "../../../src/index.js";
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
