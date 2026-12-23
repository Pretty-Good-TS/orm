import type { Expression, SqlBool } from "kysely";
import type { KyselyAdapter } from "../../../src/adapters/kysely.js";
import { Condition, Orm } from "../../../src/index.js";
import { Boss } from "./Boss.js";
import { Note } from "./Note.js";
import { Owner } from "./Owner.js";

// The registered tables derived from the list of models (README
// "Registering the adapter type"): an interface over
// `KyselyAdapter.Database`, whose members TypeScript resolves only when
// they are read, so a scope written as an expression can read the
// registered adapter while its own class is still being resolved.
const models = [Owner, Boss, Note] as const;
interface Tables extends KyselyAdapter.Database<typeof models, { int64: string }> {}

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

// a table no model declares keeps the explanatory error, on the member read
// @ts-expect-error no native query surface for this table
void Orm.adapter().query("nope");

// native predicates in a scope of a model whose table is derived
void Owner.raw().withArgument("America/Chicago").built();
export const checked = Owner.where(
  // @ts-expect-error the builder still knows the table's columns
  Condition.native("owners", (eb): Expression<SqlBool> => eb("owners.nope", "=", "a")),
);
