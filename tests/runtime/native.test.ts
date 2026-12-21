import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Condition from "../../src/model/Condition.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Matcher from "../../src/query/Matcher.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { PaymentMethod, User, seed } from "../helpers/models.js";

// Forwarded native predicates (`Condition.native`): opaque, non-portable
// conditions carrying a FUNCTION for the registered adapter's own query
// builder. This suite pins the refusal surfaces — the `nativeConditions`
// capability gate, the table validation, the matcher's opacity. Execution
// and preload-serving live in tests/integration/kysely.test.ts, against the
// adapter the predicates are actually typed for.

// The main program registers the kysely reference adapter, so this predicate
// is fully typed (an expression builder over payment_methods) — while
// FakeAdapter EXECUTES. That type/runtime split is exactly the mismatch the
// capability gate turns into a loud, early error.
const heavy = () =>
  Condition.native("payment_methods", (eb) => eb("charges_count", ">", 5));

// A private model pair over the shared tables, so a SCOPE can carry a native
// predicate without teaching the shared models (which the isolated registry
// programs — no kysely registration — must keep typechecking) about one.
class NativePaymentMethod extends Model.define(
  "NativePaymentMethod",
  "payment_methods",
  {
    id: Column.Int32,
    userId: Column.Int32,
    chargesCount: Column.Int32,
  }
)
  .associations(
    (Base) =>
      class extends Base {
        user = Association.belongsTo(NativeUser);
      },
  )
  .scope({
    heavy: (q) => q.where(heavy()),
  })
  .base() {}

class NativeUser extends Model.define("NativeUser", "users", {
  id: Column.Int32,
  email: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        paymentMethods = Association.hasMany(NativePaymentMethod, { inverse: (n) => n.user });
      },
  )
  .base() {}

describe("forwarded native predicates (refusal surfaces)", () => {
  test("gates statement conditions on the nativeConditions capability", async () => {
    const fake = new FakeAdapter(seed());
    await expect(PaymentMethod.on(fake).where(heavy()).all()).rejects.toThrow(
      /nativeConditions/
    );
    // ...before any round trip
    expect(fake.calls).toEqual([]);
  });

  test("gates every execution path, not just select", async () => {
    const fake = new FakeAdapter(seed());
    await expect(PaymentMethod.on(fake).where(heavy()).count()).rejects.toThrow(
      /nativeConditions/
    );
    await expect(
      PaymentMethod.on(fake).where(heavy()).updateAll({ status: "ok" })
    ).rejects.toThrow(/nativeConditions/);
    await expect(
      PaymentMethod.on(fake).where(heavy()).deleteAll()
    ).rejects.toThrow(/nativeConditions/);
    expect(fake.calls).toEqual([]);
  });

  test("gates include-node conditions (a scoped preload with a native scope)", async () => {
    const fake = new FakeAdapter(seed());
    await expect(
      NativeUser.on(fake)
        .includes({ paymentMethods: NativePaymentMethod.scopes.heavy })
        .all()
    ).rejects.toThrow(/nativeConditions/);
    expect(fake.calls).toEqual([]);
  });

  test("gates a native predicate nested inside a subquery filter", async () => {
    const fake = new FakeAdapter(seed());
    await expect(
      User.on(fake)
        .where((u) => u.paymentMethods.some(() => heavy()))
        .all()
    ).rejects.toThrow(/nativeConditions/);
  });

  test("refuses a native declared for another table, synchronously at where", () => {
    // Direct use is already a TYPE error; the runtime check is the backstop.
    expect(() => (User.where as any)(heavy())).toThrow(
      /Condition\.native\("payment_methods", \.\.\.\) used in a query over "users"/
    );
  });

  test("refuses a mismatched native even where the table phantom is erased", () => {
    // Through a combinator the static table check is gone (WhereExpr only);
    // the walker still catches it — including inside some(...), where the
    // scope switches to the TARGET's table.
    expect(() =>
      User.where((u) => Model.or(u.role.eq("admin"), heavy()))
    ).toThrow(/executes in the scope of the table it filters/);
    expect(() =>
      User.where((u) =>
        u.paymentMethods.some(() =>
          Condition.native("users", (eb) => eb("id", ">", 0))
        )
      )
    ).toThrow(
      /Condition\.native\("users", \.\.\.\) used in a query over "payment_methods"/
    );
  });

  test("is opaque to the matcher: unsupported, and evaluation explains itself", () => {
    const matcher = Matcher.create();
    const condition = heavy() as any;
    expect(matcher.supports([condition])).toBe(false);
    expect(() => matcher.evaluate(condition, {})).toThrow(
      /cannot be evaluated in memory/
    );
  });
});
