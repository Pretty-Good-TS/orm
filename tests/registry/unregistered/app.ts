import type { Kysely } from "kysely";
import type Adapter from "../../../src/query/Adapter.js";
import { Association, Column, Condition, Model, Orm } from "../../../src/index.js";
import { User } from "../../helpers/models.js";
import { Account } from "../traits.js";

// What an app sees BEFORE registering an adapter type: every Registry-driven
// surface is the explanatory error type — present (so hovers explain
// themselves) but unusable, never `any`. This program deliberately contains
// no augmentation; the registered surface is asserted in ../fixture and,
// suite-wide against the reference kysely adapter, in tests/types.

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B
  ? 1
  : 2
  ? true
  : false;
type Expect<T extends true> = T;

// Without a registration, the default adapter type falls back to the plain
// Adapter interface — untyped but honest.
type _default = Expect<Equal<ReturnType<typeof Orm.adapter>, Adapter>>;
// ...and so does the failure type: core's own QueryFailed until an adapter
// declares one.
type _failure = Expect<Equal<Orm.Failure, Orm.QueryFailed>>;

declare const db: Kysely<{ users: { id: number; email: string; role: string } }>;

// @ts-expect-error — no native surface typed until the app registers one
void User.query.select;
// @ts-expect-error — relation.query is gated the same way
void User.admins().query.select;
// @ts-expect-error — relation.filter too: the error type is no predicate
void db.selectFrom("users").where(User.admins().filter);
// @ts-expect-error — ...and filterAs is not callable until registered
void User.admins().filterAs("u");
// @ts-expect-error — Condition.native's predicate parameter is typed by the registration too
void Condition.native("users", (eb) => eb("id", ">", 1));

// Condition.custom, by contrast, is REGISTRY-FREE by design (a definition
// must be declarable in an adapter-free package): fully usable pre-registration.
const adminish = Condition.custom("test.adminish")<{ role: string }>({
  matches: (row, { role }) => row.role === role,
});
void User.where(adminish({ role: "admin" }));

// Metadata, by contrast, needs no registration either: undeclared, both bags
// are OPEN, so tooling metadata works from the start — untyped on read rather
// than refused. (The models imported above author both without declaring.)
type _openScope = Expect<Equal<Orm.ScopeMeta, { readonly [key: string]: unknown }>>;
type _openColumn = Expect<Equal<Orm.ColumnMeta, { readonly [key: string]: unknown }>>;
void Column.String.pipe(Column.meta({ anything: 1, at: "all" }));
void Model.scope((q) => q, { meta: { anything: 1 } });
// reads carry `unknown`, which is the honest answer without a declaration
const label: unknown = Model.columns(User)[0]!.meta?.label;
const title: unknown = Model.scopes(User)[0]!.meta?.title;
void label;
void title;

async function handles() {
  const user = (await User.find(1))!;
  // @ts-expect-error — handle anchors are gated by the registration too
  void user.paymentMethods.query.select;
  // @ts-expect-error — through handles included: same surface, same gate
  void user.organizations.query.select;
  // trait-declared surfaces see the same gate (traits.md, gate 9)
  const account = (await Account.find(1))!;
  // @ts-expect-error — a trait association's handle anchor
  void account.likes.query.select;
  // @ts-expect-error — a trait scope's relation anchor
  void Account.popular().query.select;
  // @ts-expect-error — ...and its filterAs
  void Account.popular().filterAs("a");
}
void handles;

// Array operators read as available: only a registration says what the
// database lacks, and the run time refuses each one by name.
class Tagged extends Model.define("Tagged", "taggeds", {
  id: Column.Int32,
  tags: Column.Array(Column.String),
}).base() {}
void Tagged.where((t) => t.tags.has("a"));
void Tagged.where({ tags: ["a"] });
void Tagged.where((t) => t.tags.length().gt(1));
void Tagged.where((t) => t.tags.some((tag) => tag.eq("a")));
void Tagged.where((t) => t.tags.append("a").has("a"));
void User.where((u) => u.paymentMethods.pluck((pm) => pm.kind).has("card"));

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
