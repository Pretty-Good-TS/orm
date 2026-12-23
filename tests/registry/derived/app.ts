import type { Expression, SqlBool } from "kysely";
import type { KyselyAdapter } from "../../../src/adapters/kysely.js";
import { Condition, Orm } from "../../../src/index.js";
import { Boss } from "./Boss.js";
import { Note } from "./Note.js";
import { Owner } from "./Owner.js";

// The registered tables derived from the models themselves (gaps.md,
// "KyselyAdapter.Database in the Registry"): two models associated both
// ways, each with a scope written as an expression. A scope's callback is
// checked while its class is still being resolved, and reads the registered
// adapter, so the adapter's table names must be known without asking a
// model for its class: they are written out, and each table's columns are
// derived.
interface Tables {
  owners: KyselyAdapter.Table<typeof Owner, { int64: string }> & KyselyAdapter.Table<typeof Boss, { int64: string }>;
  notes: KyselyAdapter.Table<typeof Note, { int64: string }>;
}

declare module "../../../src/index.js" {
  interface Registry {
    adapter: KyselyAdapter<Tables, "postgres">;
  }
}

void Owner.query.select.select(["owners.id", "owners.manager_id"]).where("owners.role", "=", "a");
// @ts-expect-error not a column of the table
void Owner.query.select.select("owners.nope");
void Orm.adapter().filter(Owner.a());
void Orm.adapter().filter(Boss.funded());
void Boss.query.select.select(["owners.budget", "owners.role"]);
void Orm.adapter().db.selectFrom("notes").where(Note.top().filter);

// Outside the Registry the list form is usable, here as the check that the
// interface names every model's table and nothing else.
const models = [Owner, Boss, Note] as const;
type Listed = keyof KyselyAdapter.Database<typeof models>;
export const complete: [Listed, keyof Tables] extends [keyof Tables, Listed] ? true : false = true;

// native predicates in a scope of a model whose table is derived
void Owner.raw().withArgument("America/Chicago").built();
export const checked = Owner.where(
  // @ts-expect-error the builder still knows the table's columns
  Condition.native("owners", (eb): Expression<SqlBool> => eb("owners.nope", "=", "a")),
);
