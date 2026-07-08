import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import { PaymentMethod, Profile, User } from "../helpers/models.js";

describe("where", () => {
  test("criteria keys and values are column-checked", () => {
    void User.where({ email: "a@b.c" });
    void User.where({ role: ["admin"] });
    // @ts-expect-error — unknown column
    void User.where({ nope: 1 });
    // @ts-expect-error — wrong value type
    void User.where({ email: 1 });
    // @ts-expect-error — not a member of the literal union
    void PaymentMethod.where({ kind: "cash" });
    // @ts-expect-error — associations are not criteria
    void User.where({ paymentMethods: [] });
  });

  test("operators are per-column-type", () => {
    void PaymentMethod.where((pm) => pm.chargesCount.gt(5));
    void User.where((u) => u.email.like("%@a.com"));
    void Profile.where((p) => p.bio.isNull());
    void Profile.where((p) => p.bio.isNotNull());
    // @ts-expect-error — like is for string columns
    void PaymentMethod.where((pm) => pm.chargesCount.like("%5%"));
    // @ts-expect-error — isNull is only offered on nullable columns
    void User.where((u) => u.email.isNull());
    // @ts-expect-error — comparison value must match the column type
    void PaymentMethod.where((pm) => pm.chargesCount.gt("5"));
    // @ts-expect-error — in takes an array of column values
    void User.where((u) => u.role.in(["nope"]));
  });

  test("combinators wrap expressions; grouping is explicit", () => {
    void User.where((u) =>
      Model.or(u.email.like("%@a.com"), Model.and(u.role.eq("admin"), Model.not(u.id.eq(1)))),
    );
    // @ts-expect-error — the callback must return a predicate expression
    void User.where((u) => true);
    // @ts-expect-error — a raw record predicate is not the API
    void User.where((u) => u.email === "a@b.c");
  });

  test("order picks are property accesses", () => {
    void User.order((u) => u.email, "desc");
    void User.order((u) => u.id);
    // @ts-expect-error — unknown column
    void User.order((u) => u.nope);
  });

  test("reserved scope names are rejected at the definition", () => {
    void Model.define("Ok", "oks", { id: Column.Number }).scope({
      recent: (q) => q,
    });
    void Model.define("Bad", "bads", { id: Column.Number }).scope({
      // @ts-expect-error — `count` would silently replace the static
      count: (q) => q,
    });
    void Model.define("Bad2", "bads", { id: Column.Number }).scope({
      // @ts-expect-error — thenable protocol name
      then: (q) => q,
    });
    void Model.define("Bad3", "bads", { id: Column.Number }).scope({
      // @ts-expect-error — `query` is the native query surface
      query: (q) => q,
    });
    void Model.define("Bad4", "bads", { id: Column.Number }).scope({
      // @ts-expect-error — `filter` is the composed-predicate surface
      filter: (q) => q,
    });
    void Model.define("Bad5", "bads", { id: Column.Number }).scope({
      // @ts-expect-error — `cols` is the column-reference static
      cols: (q) => q,
    });
  });

  test("updateAll accepts partial column values only", () => {
    void PaymentMethod.updateAll({ status: "ok" });
    // @ts-expect-error — wrong value type
    void PaymentMethod.updateAll({ status: "gone" });
    // @ts-expect-error — associations are not writable columns
    void User.updateAll({ paymentMethods: [] });
  });
});
