import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import { PaymentMethod, User, seed } from "../helpers/models.js";

// Correlated existence filters: a some/none builder referencing the
// ENCLOSING builder's columns emits the `exists` IR form (per-row truth —
// executed natively by adapters, never lowered), while filters without
// outer refs keep emitting the lowerable `subquery` form.

describe("correlated existence filters", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("child-vs-parent column comparisons emit a correlated exists", async () => {
    // "payment methods with a single charge exceeding their charges_count"
    const methods = await PaymentMethod.on(adapter)
      .where((pm) => pm.charges.some((c) => c.amount.gt(pm.chargesCount)))
      .all();
    expect(methods.map((m) => m.id)).toEqual([1, 3]);
    expect(adapter.lastSelect().conditions).toEqual([
      {
        exists: {
          model: "Charge",
          table: "charges",
          conditions: [
            {
              operand: { column: "payment_method_id" },
              op: "eq",
              outerColumn: "id",
              outerTable: "payment_methods",
            },
            {
              operand: { column: "amount" },
              op: "gt",
              outerColumn: "charges_count",
              outerTable: "payment_methods",
            },
          ],
        },
      },
    ]);
    // count and writes carry the same condition
    expect(
      await PaymentMethod.on(adapter)
        .where((pm) => pm.charges.some((c) => c.amount.gt(pm.chargesCount)))
        .count()
    ).toBe(2);
  });

  test("belongsTo correlation, and none() with NULL data follows SQL", async () => {
    class Owner extends Model.define("Owner", "owners", {
      id: Column.Int32,
      minAmount: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            docs = Association.hasMany(Doc, { inverse: (d) => d.owner });
          },
      )
      .base() {}
    class Doc extends Model.define("Doc", "docs", {
      id: Column.Int32,
      ownerId: Column.Nullable(Column.Int32),
      amount: Column.Nullable(Column.Int32),
    })
      .associations(
        (Base) =>
          class extends Base {
            owner = Association.belongsTo(Owner);
          },
      )
      .base() {}
    const fake = new FakeAdapter({
      owners: [
        { id: 1, min_amount: 10 },
        { id: 2, min_amount: 100 },
      ],
      docs: [
        { id: 1, owner_id: 1, amount: 50 }, // beats owner 1's minimum
        { id: 2, owner_id: 2, amount: 50 }, // under owner 2's minimum
        { id: 3, owner_id: null, amount: 50 }, // orphan
        { id: 4, owner_id: 1, amount: null }, // NULL datum: UNKNOWN, never true
      ],
    });
    const qualifying = await Doc.on(fake)
      .where((d) => d.owner.some((o) => o.minAmount.lt(d.amount)))
      .all();
    expect(qualifying.map((d) => d.id)).toEqual([1]);
    // none(): orphans included; the NULL-amount doc matches no owner either
    const failing = await Doc.on(fake)
      .where((d) => d.owner.none((o) => o.minAmount.lt(d.amount)))
      .all();
    expect(failing.map((d) => d.id)).toEqual([2, 3, 4]);
  });

  test("nested correlation to the middle scope rides INSIDE a lowerable subquery", async () => {
    // u-level filter is uncorrelated (no u refs) → outer form stays
    // `subquery`; the c-level filter references pm (its parent) → inner
    // `exists`, self-contained within the payment_methods scope.
    const users = await User.on(adapter)
      .where((u) =>
        u.paymentMethods.some((pm) =>
          pm.charges.some((c) => c.amount.gt(pm.chargesCount))
        )
      )
      .all();
    expect(users.map((u) => u.id)).toEqual([1]);
    const condition = adapter.lastSelect().conditions[0]!;
    if (!("subquery" in condition)) throw new Error("expected subquery form");
    expect(condition.subquery.table).toBe("payment_methods");
    expect(condition.subquery.conditions).toEqual([
      {
        exists: {
          model: "Charge",
          table: "charges",
          conditions: [
            {
              operand: { column: "payment_method_id" },
              op: "eq",
              outerColumn: "id",
              outerTable: "payment_methods",
            },
            {
              operand: { column: "amount" },
              op: "gt",
              outerColumn: "charges_count",
              outerTable: "payment_methods",
            },
          ],
        },
      },
    ]);

    // ...and lowering splits the outer subquery while the exists survives
    // inside the inner select, so incapable adapters agree
    const lowered = new FakeAdapter(seed(), {
      plugins: [lowerUncorrelatedSubqueries()],
    });
    const viaLowering = await User.on(lowered)
      .where((u) =>
        u.paymentMethods.some((pm) =>
          pm.charges.some((c) => c.amount.gt(pm.chargesCount))
        )
      )
      .all();
    expect(viaLowering.map((u) => u.id)).toEqual([1]);
    expect(lowered.lastSelect().conditions).toEqual([
      { operand: { column: "id" }, op: "in", value: [1] },
    ]);
    const innerSelect = lowered.selects()[lowered.selects().length - 2]!;
    expect(innerSelect.table).toBe("payment_methods");
    expect(JSON.stringify(innerSelect.conditions)).toContain("exists");
  });

  test("through correlation nests exists per hop, outer refs skipping the join", async () => {
    class Student extends Model.define("Student", "students", {
      id: Column.Int32,
      grade: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            enrollments = Association.hasMany(Enrollment, { inverse: (e) => e.student });
            courses = Association.hasMany(Course, {
              through: Association.via(Enrollment, (e) => [e.student, e.course]),
            });
          },
      )
      .base() {}
    class Course extends Model.define("Course", "courses", {
      id: Column.Int32,
      level: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            enrollments = Association.hasMany(Enrollment, { inverse: (e) => e.course });
          },
      )
      .base() {}
    class Enrollment extends Model.define("Enrollment", "enrollments", {
      id: Column.Int32,
      studentId: Column.Int32,
      courseId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            student = Association.belongsTo(Student);
            course = Association.belongsTo(Course);
          },
      )
      .base() {}
    const fake = new FakeAdapter({
      students: [
        { id: 1, grade: 3 },
        { id: 2, grade: 1 },
      ],
      courses: [
        { id: 1, level: 2 },
        { id: 2, level: 5 },
      ],
      enrollments: [
        { id: 1, student_id: 1, course_id: 1 },
        { id: 2, student_id: 1, course_id: 2 },
        { id: 3, student_id: 2, course_id: 1 },
      ],
    });
    // "students enrolled in a course at or below their grade"
    const ready = await Student.on(fake)
      .where((s) => s.courses.some((c) => c.level.lte(s.grade)))
      .all();
    expect(ready.map((s) => s.id)).toEqual([1]);
    expect(fake.lastSelect().conditions).toEqual([
      {
        exists: {
          model: "Enrollment",
          table: "enrollments",
          conditions: [
            {
              operand: { column: "student_id" },
              op: "eq",
              outerColumn: "id",
              outerTable: "students",
            },
            {
              exists: {
                model: "Course",
                table: "courses",
                conditions: [
                  {
                    operand: { column: "id" },
                    op: "eq",
                    outerColumn: "course_id",
                    outerTable: "enrollments",
                  },
                  // the user's ref reaches PAST the join to the owner
                  {
                    operand: { column: "level" },
                    op: "lte",
                    outerColumn: "grade",
                    outerTable: "students",
                  },
                ],
              },
            },
          ],
        },
      },
    ]);
  });

  test("scope discipline: same-scope, two-levels-out, and shadowing all refuse", async () => {
    // same builder: no column-vs-column IR form (yet)
    expect(() =>
      PaymentMethod.on(adapter).where((pm) => pm.chargesCount.gt(pm.id))
    ).toThrow(/same builder/);
    // correlation reaches exactly one level
    expect(() =>
      User.on(adapter).where((u) =>
        u.paymentMethods.some((pm) => pm.charges.some((c) => c.amount.gt(u.id)))
      )
    ).toThrow(/ONE level/);
    // a self-referential chain would shadow the outer table in SQL
    class Person extends Model.define("Person", "people", {
      id: Column.Int32,
      rank: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            friends = Association.hasMany(Person, {
              through: Association.via(Friendship, (f) => [f.person, f.friend]),
            });
          },
      )
      .base() {}
    class Friendship extends Model.define("Friendship", "friendships", {
      id: Column.Int32,
      personId: Column.Int32,
      friendId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            person = Association.belongsTo(Person);
            friend = Association.belongsTo(Person);
          },
      )
      .base() {}
    void Friendship;
    const people = new FakeAdapter({ people: [], friendships: [] });
    expect(() =>
      Person.on(people).where((p) => p.friends.some((f) => f.rank.gt(p.rank)))
    ).toThrow(/shadowed.*native anchor/s);
  });

  test("core gates on the correlatedSubqueries capability, before any round trip", async () => {
    const incapable = new FakeAdapter(seed(), {
      capabilities: { correlatedSubqueries: false },
    });
    const correlated = () =>
      PaymentMethod.on(incapable).where((pm) =>
        pm.charges.some((c) => c.amount.gt(pm.chargesCount))
      );
    await expect(correlated().all()).rejects.toThrow(/correlatedSubqueries/);
    await expect(correlated().count()).rejects.toThrow(/correlatedSubqueries/);
    await expect(correlated().updateAll({ status: "expired" })).rejects.toThrow(
      /correlatedSubqueries/
    );
    await expect(correlated().deleteAll()).rejects.toThrow(
      /correlatedSubqueries/
    );
    // refused up front: the adapter never saw a statement
    expect(incapable.calls).toHaveLength(0);
    // uncorrelated filters still run — the gate is per-query, not per-adapter
    expect(
      await PaymentMethod.on(incapable)
        .where((pm) => pm.charges.some())
        .count()
    ).toBe(2);
  });

  test("the gate covers correlated scopes riding include-node conditions", async () => {
    class Mall extends Model.define("Mall", "malls2", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            shops = Association.hasMany(Shop, { inverse: (s) => s.mall });
          },
      )
      .base() {}
    class Shop extends Model.define("Shop", "shops2", {
      id: Column.Int32,
      mallId: Column.Int32,
      cap: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            mall = Association.belongsTo(Mall);
            visits = Association.hasMany(Visit, { inverse: (v) => v.shop });
          },
      )
      .scope({
        crowded: (q) =>
          q.where((s: any) => s.visits.some((v: any) => v.count.gt(s.cap))),
      })
      .base() {}
    class Visit extends Model.define("Visit", "visits2", {
      id: Column.Int32,
      shopId: Column.Int32,
      count: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            shop = Association.belongsTo(Shop);
          },
      )
      .base() {}
    void Visit;
    const tables = {
      malls2: [{ id: 1 }],
      shops2: [
        { id: 1, mall_id: 1, cap: 5 },
        { id: 2, mall_id: 1, cap: 50 },
      ],
      visits2: [
        { id: 1, shop_id: 1, count: 10 },
        { id: 2, shop_id: 2, count: 10 },
      ],
    };
    // capable: the correlated scope preloads and serves
    const served = new FakeAdapter(tables);
    const mall = (await Mall.on(served)
      .includes({ shops: Shop.scopes.crowded })
      .find(1))!;
    expect(mall.shops.crowded().map((s: any) => s.id)).toEqual([1]);
    // incapable: refused up front — include-node conditions are gated too
    const incapable = new FakeAdapter(tables, {
      capabilities: { correlatedSubqueries: false },
    });
    await expect(
      Mall.on(incapable).includes({ shops: Shop.scopes.crowded }).find(1)
    ).rejects.toThrow(/correlatedSubqueries/);
    expect(incapable.calls).toHaveLength(0);
  });

  test("correlated writes route through the same conditions", async () => {
    const affected = await PaymentMethod.on(adapter)
      .where((pm) => pm.charges.some((c) => c.amount.gt(pm.chargesCount)))
      .updateAll({ status: "expired" });
    expect(affected).toBe(2); // methods 1 and 3; 2 and 4 were expired already
    expect(
      adapter.tables["payment_methods"]!.map((row) => row["status"])
    ).toEqual(["expired", "expired", "expired", "expired"]);
  });
});
