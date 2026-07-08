import { describe, test } from "vitest";
import Model from "../../src/Model.js";
import {
  Membership,
  Note,
  Organization,
  PaymentMethod,
  User,
} from "../helpers/models.js";

// Existence filters in the expression builder: association members surface
// `some`/`none`, typed against the TARGET (its scope expressions or a nested
// builder). Property accesses on a homomorphic projection — they rename.

describe("existence filter types", () => {
  test("some/none accept the target's scope expressions and builders", () => {
    void User.where((u) => u.paymentMethods.some());
    void User.where((u) => u.paymentMethods.some(PaymentMethod.scopes.ok));
    void User.where((u) =>
      u.paymentMethods.some(
        Model.or(PaymentMethod.scopes.cards, PaymentMethod.scopes.byKind("bank")),
      ),
    );
    void User.where((u) => u.paymentMethods.none((pm) => pm.chargesCount.gt(5)));
    // belongsTo and through members carry the same surface
    void PaymentMethod.where((pm) => pm.user.some((u) => u.role.eq("admin")));
    void User.where((u) => u.organizations.some(Organization.scopes.pro));
    void Organization.where((o) => o.members.some(User.scopes.admins));
    // nesting recurses across models
    void User.where((u) =>
      u.paymentMethods.some((pm) => pm.user.some((inner) => inner.id.gt(0))),
    );
  });

  test("the filter is typed by the target, not the owner", () => {
    // @ts-expect-error — admins is a User scope, not a PaymentMethod one
    void User.where((u) => u.paymentMethods.some(User.scopes.admins));
    // @ts-expect-error — role is a User column; the nested builder is PaymentMethod-space
    void User.where((u) => u.paymentMethods.some((pm) => pm.role.eq("admin")));
  });

  test("only association members carry some/none", () => {
    // @ts-expect-error — a column ref has no existence filter
    void User.where((u) => u.email.some());
    // @ts-expect-error — polymorphic members span several tables: excluded
    void Note.where((n) => n.subject.some());
    // @ts-expect-error — and unknown members stay unknown
    void User.where((u) => u.missing.some());
  });

  test("existence refs are not orderable columns", () => {
    // @ts-expect-error — order picks a column ref, not an association
    void User.order((u) => u.paymentMethods);
  });

  test("membership scope exprs work on the join model too", () => {
    void Membership.where((m) => m.organization.some(Organization.scopes.pro));
    void Membership.where((m) => m.user.some());
  });

  test("correlated refs: same value type required, nullability may differ", () => {
    // number vs number — the correlated comparison compiles
    void PaymentMethod.where((pm) =>
      pm.charges.some((c) => c.amount.gt(pm.chargesCount)),
    );
    // string vs string across an `as`-declared association
    void User.where((u) => u.notes.some((n) => n.body.eq(u.email)));
    // nullable outer against non-null inner is fine (SQL 3VL covers NULLs)
    void User.where((u) =>
      u.profile.some((p) => p.bio.eq(u.email)),
    );
    // @ts-expect-error — a literal-union column never equals a plain string ref
    void User.where((u) => u.paymentMethods.some((pm) => pm.kind.eq(u.email)));
    // @ts-expect-error — number ref into a string comparison
    void User.where((u) => u.paymentMethods.some((pm) => pm.status.eq(pm.id)));
  });
});
