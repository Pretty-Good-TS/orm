import { describe, expectTypeOf, test } from "vitest";
import { Charge, PaymentMethod, User } from "../helpers/models.js";

// Association-scalar types (scalar.md): aggregate refs carry SQL's
// empty-set nullability (`count` never null, the rest `| null`),
// comparisons take NonNullable values with `isNull()` as the explicit
// probe, path columns are always nullable, and scalar refs are excluded
// from every own-column position (group keys, aggregate picks, comparison
// values) by the required brand.

describe("aggregate ref types", () => {
  test("count is never null; sum/avg/min/max carry the empty-set null", () => {
    void PaymentMethod.where((pm) => {
      // count(): no isNull — the type says it cannot be null
      expectTypeOf(pm.charges.count()).not.toHaveProperty("isNull");
      // sum(): nullable — isNull()/isNotNull() offered
      expectTypeOf(pm.charges.sum((c) => c.amount)).toHaveProperty("isNull");
      expectTypeOf(pm.charges.max((c) => c.amount)).toHaveProperty("isNotNull");
      return pm.charges.count().gte(2);
    });
  });

  test("comparisons take NonNullable values", () => {
    void PaymentMethod.where((pm) =>
      // @ts-expect-error — a null comparison value is never what SQL means;
      // probe nullness with isNull()
      pm.charges.sum((c) => c.amount).eq(null),
    );
    void PaymentMethod.where((pm) =>
      // @ts-expect-error — count compares against numbers
      pm.charges.count().gte("2"),
    );
  });

  test("sum/avg picks are constrained numeric; plural columns don't exist", () => {
    void User.where((u) =>
      // @ts-expect-error — kind is a string-literal column
      u.paymentMethods.sum((pm) => pm.kind).gte(1),
    );
    void User.where((u) =>
      // @ts-expect-error — a plural member has no "the value": aggregates only
      u.paymentMethods.chargesCount,
    );
  });

  test("scalar-vs-own-column comparisons accept the builder's refs", () => {
    void PaymentMethod.where((pm) =>
      pm.charges.sum((c) => c.amount).gt(pm.chargesCount),
    );
    void PaymentMethod.where((pm) =>
      // @ts-expect-error — the ref's value type must match the scalar's
      pm.charges.count().gt(pm.kind),
    );
  });
});

describe("path ref types", () => {
  test("singular paths expose target columns, always nullable", () => {
    void User.where((u) => u.profile.bio.isNull());
    void Charge.where((c) => c.paymentMethod.user.email.eq("a@x.com"));
    void Charge.where((c) =>
      // a path may end in a plural aggregate
      c.paymentMethod.user.paymentMethods.count().gte(3),
    );
    void User.where((u) =>
      // @ts-expect-error — a non-nullable column still nullables through the
      // path (missing row), so eq(null) stays refused but isNull exists
      u.profile.userId.eq(null),
    );
    void User.where((u) => u.profile.userId.isNull());
  });

  test("the typed path depth caps; the runtime keeps going", () => {
    // four association steps in, the type stops offering members
    void User.where((u) => {
      const capped = u.profile.user.profile.user.profile;
      expectTypeOf(capped).toEqualTypeOf<{}>();
      return u.profile.bio.isNull();
    });
  });
});

describe("exclusions from own-column positions", () => {
  test("scalar refs cannot key a group", () => {
    // @ts-expect-error — group keys are own columns
    void PaymentMethod.groupBy((pm) => pm.charges.count());
  });

  test("scalar refs are not aggregate picks", () => {
    // @ts-expect-error — whole-relation picks are own columns
    void User.sum((u) => u.paymentMethods.count());
  });

  test("scalar refs are not comparison values", () => {
    void PaymentMethod.where((pm) =>
      // @ts-expect-error — write the comparison on the scalar itself
      pm.chargesCount.gt(pm.charges.count()),
    );
  });
});

describe("order picks", () => {
  test("order takes own columns and scalars, nothing else", () => {
    void PaymentMethod.order((pm) => pm.chargesCount);
    void PaymentMethod.order((pm) => pm.charges.count(), "desc");
    void User.order((u) => u.profile.bio);
    // @ts-expect-error — a bare plural member is not orderable: which row's?
    void PaymentMethod.order((pm) => pm.charges);
  });
});

describe("every", () => {
  test("the filter is required and target-typed", () => {
    void PaymentMethod.where((pm) => pm.charges.every((c) => c.amount.gte(50)));
    // @ts-expect-error — every() with no filter is vacuously true
    void PaymentMethod.where((pm) => pm.charges.every());
    void User.where((u) =>
      // @ts-expect-error — the builder is typed over the TARGET
      u.paymentMethods.every((pm) => pm.noSuchColumn.eq(1)),
    );
  });
});
