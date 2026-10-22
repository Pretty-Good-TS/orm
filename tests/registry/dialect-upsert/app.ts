import { Column, Model } from "../../../src/index.js";
import type { KyselyAdapter } from "../../../src/adapters/kysely.js";

// The conflict-target capability (writes.md §2), NEGATIVE half: this
// program registers the "mysql" dialect, which resolves an insert's
// conflict against any unique key and cannot name a target. So `conflict`
// is refused on `upsert` and `upsertAll`, the payload needs no `id`
// (there is no primary-key default to fall back to), and `update` keeps
// working. tsc fails on an unused `@ts-expect-error`, so a vacuous pass is
// impossible.

interface MysqlDatabase {
  accounts: { id: number; email: string; name: string };
}

declare module "../../../src/index.js" {
  interface Registry {
    adapter: KyselyAdapter<MysqlDatabase, "mysql">;
  }
}

class Account extends Model.define("Account", "accounts", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  email: Column.String,
  name: Column.String,
}).base() {}

// Any unique key conflicts: no target, no id requirement.
void Account.upsert({ email: "a@x.com", name: "A" });
void Account.upsert({ email: "a@x.com", name: "A" }, { update: (c) => [c.name] });
void Account.upsertAll([{ email: "a@x.com", name: "A" }]);

// With no target the matched key is not knowable, so only the update set
// narrows the record.
export const narrowing = async () => {
  const r = await Account.upsert({ email: "a@x.com", name: "A" }, { update: (c) => [c.name] });
  const name: "A" = r.name;
  // @ts-expect-error email may be the existing row's
  const email: "a@x.com" = r.email;
  void name;
  void email;
};

// @ts-expect-error the mysql dialect names no conflict target
void Account.upsert({ email: "a@x.com", name: "A" }, { conflict: (c) => [c.email] });
// @ts-expect-error likewise on the bulk form
void Account.upsertAll([{ email: "a@x.com", name: "A" }], { conflict: (c) => [c.email] });
