import type { Kysely } from "kysely";
import {
  KyselyAdapter,
  type ScopedTableQuery,
  type TableFilter,
  type TableQuery,
} from "../../../src/adapters/kysely.js";
import { Column, Model, Orm } from "../../../src/index.js";
import { Note, PaymentMethod, User } from "../../helpers/models.js";
import { Account, Findable } from "../traits.js";

// The redux-DefaultRootState pattern: an app registers its concrete adapter
// type once, and everything the library hands back carries it — no generics
// threading. This fixture is the proof that the declaration merge reaches
// through the entry module's re-export.

interface Database {
  users: { id: number; email: string; role: string };
  payment_methods: {
    id: number;
    user_id: number;
    kind: string;
    status: string;
    charges_count: number;
  };
  organizations: { id: number; name: string; plan: string };
  // the trait topology's tables (../traits.ts)
  accounts: { id: number; email: string; likes_count: number };
  likes: { id: number; liker_type: string; liker_id: number };
}

declare module "../../../src/index.js" {
  interface Registry {
    adapter: KyselyAdapter<Database>;
  }
}

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B
  ? 1
  : 2
  ? true
  : false;
type Expect<T extends true> = T;

// Orm.adapter() is the registered type, so its typed surface (`db`, `filter`)
// is reachable anywhere without casts.
type _adapter = Expect<
  Equal<ReturnType<typeof Orm.adapter>, KyselyAdapter<Database>>
>;
export const db: Kysely<Database> = Orm.adapter().db;

// The transaction callback carries it too — the guard prototype-delegates,
// so the concrete surface is honest, not aspirational.
// (Awaited: a transaction is lazy, so an unconsumed one is a no-op.)
async function transactionPins() {
  await Orm.transaction(async (tx) => {
    const inner: Kysely<Database> = tx.db;
    void inner;
    void tx.filter(User.admins());
    // The tx-scoped native surface: User.query resolves the AMBIENT adapter,
    // so inside a transaction the anchor comes from tx.
    void tx.query(User).update.set({ role: "member" }).where("users.id", "=", 1);
  });
}
void transactionPins;

// Model.query is the registered adapter's native surface for the model's
// table — select/insert/update/delete builders, fully typed by Database.
type _query = Expect<
  Equal<typeof User.query, TableQuery<Database, "users">>
>;
void User.query.select.selectAll().where("users.role", "=", "admin");
void User.query.update.set({ role: "member" }).where("users.id", "=", 1);
void User.query.insert.values({ id: 3, email: "c@x.com", role: "member" });
void User.query.delete.where("users.id", "=", 3);
void PaymentMethod.query.select.selectAll().where("payment_methods.kind", "=", "card");
// @ts-expect-error — wrong table's column
void User.query.select.selectAll().where("payment_methods.kind", "=", "card");
// @ts-expect-error — unknown column in set
void User.query.update.set({ missing: 1 });
// ...and it composes with filter: ORM scope, native SQL around it.
void User.query.select
  .where(Orm.adapter().filter(User.admins()))
  .select((eb) => eb.fn.countAll().as("n"));

// relation.query: the native anchor with the relation's WHERE pre-applied —
// the direct way to `.query` off a composed scope. INSERT is absent (a row
// filter cannot scope it); the resolved adapter is the RELATION's, so
// `User.on(tx).admins().query` stays inside the transaction.
type _relationQuery = Expect<
  Equal<
    ReturnType<typeof User.admins>["query"],
    ScopedTableQuery<Database, "users">
  >
>;
void User.admins().query.select.selectAll().orderBy("users.id");
void User.admins().where({ id: [1, 2] }).query.update.set({ role: "member" });
void PaymentMethod.byKind("card").query.delete.executeTakeFirst();
// @ts-expect-error — a scoped anchor has no insert
void User.admins().query.insert;
// @ts-expect-error — wrong table's column on the scoped builder
void User.admins().query.select.selectAll().where("payment_methods.kind", "=", "x");

// Association handles carry the anchor too, scoped to the owner's rows via
// the association's routing — and typed by the TARGET's table.
async function handleAnchors() {
  const user = (await User.find(1))!;
  const methods: ScopedTableQuery<Database, "payment_methods"> =
    user.paymentMethods.query;
  void methods;
  // chained scope calls keep the anchor (chain-terminating member)
  void user.paymentMethods.cards().query.select.selectAll();
  void user.paymentMethods.query.update.set({ status: "expired" });
  // @ts-expect-error — a handle anchor has no insert either
  void user.paymentMethods.query.insert;
  // @ts-expect-error — wrong table's column
  void user.paymentMethods.query.select.selectAll().where("users.role", "=", "x");

  // belongsTo anchors on the target's table
  const pm = (await PaymentMethod.find(1))!;
  const owner: ScopedTableQuery<Database, "users"> = pm.user.query;
  void owner;

  // a loaded handle keeps the identical anchor surface (never flips)
  const loaded = (await User.includes({ paymentMethods: {} }).find(1))!;
  const still: ScopedTableQuery<Database, "payment_methods"> =
    loaded.paymentMethods.query;
  void still;

  // the notes table is not in this Database — the anchor is the explanatory
  // error type, same gating as every other native surface
  // @ts-expect-error — no native query surface for this table
  void user.notes.query.select.selectAll();

  // polymorphic members have no single table to anchor: no query at all
  const note = (await Note.find(1))!;
  // @ts-expect-error — poly handles carry no native anchor
  void note.subject.query;

  // through handles anchor on the TARGET's table — the routing pre-applies
  // as an `id IN (join subquery)` condition, so the JOIN table (memberships,
  // deliberately absent from this Database) never appears in the anchor's
  // type; it rides inside the condition at runtime.
  const organizations: ScopedTableQuery<Database, "organizations"> =
    user.organizations.query;
  void organizations;
  void user.organizations.pro().query.select.selectAll();
  void user.primaryOrganization?.query.update.set({ plan: "free" });
  // @ts-expect-error — a through anchor is scoped: no insert, like any other
  void user.organizations.query.insert;
}
void handleAnchors;

// Trait-declared surfaces are members like any other: a trait scope's
// relation and a trait association's handle carry the native anchor and
// the seam-checked filter, typed by the registration (traits.md, gate 9).
type _traitScopeQuery = Expect<
  Equal<ReturnType<typeof Account.popular>["query"], ScopedTableQuery<Database, "accounts">>
>;
type _traitScopeFilter = Expect<
  Equal<ReturnType<typeof Account.popular>["filter"], TableFilter<Database, "accounts">>
>;
void Account.popular().query.select.selectAll().orderBy("accounts.likes_count", "desc");
void db.selectFrom("accounts").where(Account.popular().filter);
// @ts-expect-error — the accounts table is not in this query's scope
void db.selectFrom("likes").where(Account.popular().filter);
async function traitHandleAnchors() {
  const account = (await Account.find(1))!;
  const likes: ScopedTableQuery<Database, "likes"> = account.likes.query;
  void likes;
  void account.likes.query.update.set({ liker_type: "Account" });
  // @ts-expect-error — a handle anchor has no insert
  void account.likes.query.insert;
  // @ts-expect-error — wrong table's column
  void account.likes.query.select.selectAll().where("accounts.email", "=", "x");
  // a loaded handle keeps the anchor
  const loaded = (await Account.includes({ likes: {} }).find(1))!;
  const still: ScopedTableQuery<Database, "likes"> = loaded.likes.query;
  void still;
}
void traitHandleAnchors;

// A generic trait static is callable on a host whose table the registered
// adapter types: `Model.Trait.With` types its relations at the `string`
// table, where the native surface is `unknown`, so the host's own typed
// surfaces are assignable to it (before, the `string` table's error type
// refused every registered host with TS2684).
const findable: Model.Trait.With<Findable> = Account;
void findable;
async function traitStatics() {
  const account = (await Account.byEmail("a@example.com"))!;
  const likesCount: number = account.likesCount;
  void likesCount;
}
void traitStatics;

// Composed filters are typed against the registered DB schema.
void db.selectFrom("users").where(Orm.adapter().filter(User.admins()));
void db
  .selectFrom("users")
  .innerJoin("payment_methods", "payment_methods.user_id", "users.id")
  .where(Orm.adapter().filter(PaymentMethod.byKind("card")));
// @ts-expect-error — the users table is not in this query's scope
void db.selectFrom("payment_methods").where(Orm.adapter().filter(User.admins()));

// relation.filter: the same predicate without naming the adapter — typed
// through the Registry like `.query`, and seam-checked (below).
type _filter = Expect<
  Equal<ReturnType<typeof User.admins>["filter"], TableFilter<Database, "users">>
>;
void db.selectFrom("users").where(User.admins().filter);
void db
  .selectFrom("payment_methods")
  .innerJoin("users", "users.id", "payment_methods.user_id")
  .where(User.admins().filter)
  .where(PaymentMethod.byKind("card").filter);
// @ts-expect-error — the users table is not in this query's scope
void db.selectFrom("payment_methods").where(User.admins().filter);

// Existence filters (semi-join subqueries) are ordinary conditions — they
// ride relation.filter into hand-written queries fully typed.
void db
  .selectFrom("users")
  .where(
    User.where((u) => u.paymentMethods.some(PaymentMethod.scopes.ok)).filter,
  );

// Model.cols / Model.alias: model-space column refs that co-rename with the
// column definitions — zero raw strings in a composed query.
type _cols = Expect<Equal<typeof User.cols.id, "users.id">>;
type _colsSnake = Expect<
  Equal<typeof PaymentMethod.cols.chargesCount, "payment_methods.charges_count">
>;
void db
  .selectFrom(User.table)
  .innerJoin(PaymentMethod.table, PaymentMethod.cols.userId, User.cols.id)
  .where(User.admins().filter)
  .orderBy(PaymentMethod.cols.chargesCount, "desc")
  .select(User.cols.email);

// Aliased occurrences: `filterAs` + `alias` qualify by the bound name, so
// self-joins get one predicate per occurrence.
const author = User.alias("author");
const reviewer = User.alias("reviewer");
type _from = Expect<Equal<typeof reviewer.from, "users as reviewer">>;
type _aliasCol = Expect<Equal<typeof reviewer.cols.id, "reviewer.id">>;
void db
  .selectFrom(author.from)
  .innerJoin(reviewer.from, reviewer.cols.id, author.cols.id)
  .where(User.admins().filterAs("reviewer"))
  .select(author.cols.email);
// `alias().name` is the literal, so the alias can be spelled exactly once
void db.selectFrom(reviewer.from).where(User.admins().filterAs(reviewer.name));
// @ts-expect-error — no "x" alias in this query's scope
void db.selectFrom(reviewer.from).where(User.admins().filterAs("x"));
// @ts-expect-error — the table-qualified filter does not fit under an alias
void db.selectFrom(reviewer.from).where(User.admins().filter);

// The model ↔ schema seam rides relation.filter (the adapter publishes the
// table's row type; columns are compared in snake space): a drifted model's
// filter is the explanatory error type, not a predicate.
class Drifted extends Model.define("Drifted", "users", {
  id: Column.Int32,
  nickName: Column.String, // no nick_name column in Database.users
}).base() {}
// @ts-expect-error — nick_name is missing from the DB schema's table
void db.selectFrom("users").where(Drifted.relation().filter);
// @ts-expect-error — the aliased form is gated the same way
void db.selectFrom("users as u").where(Drifted.relation().filterAs("u"));

// ...and a table absent from the registered DB gates filter like query.
async function absentTableFilter() {
  // @ts-expect-error — no native surface for notes in this Database
  void db.selectFrom("users").where(Note.short().filter);
}
void absentTableFilter;

// configure() checks the promise where it is made: an adapter that doesn't
// live up to the registration is rejected.
declare const someOtherAdapter: import("../../../src/index.js").Adapter;
// @ts-expect-error — not a KyselyAdapter<Database>
Orm.configure({ adapter: someOtherAdapter });
Orm.configure({ adapter: new KyselyAdapter(db, { dialect: "postgres" }) });
