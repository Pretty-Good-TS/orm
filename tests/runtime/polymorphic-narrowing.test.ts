import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import type { WhereBuild } from "../../src/model/Relation.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { Bookable, BookableTemplate, Service, Studio, narrowingModels, narrowingSeed } from "../helpers/narrowing.js";
import { filterCases } from "../helpers/narrowing-cases.js";
import { Badge, Owner, Sticker, polymorphicSeed } from "../helpers/polymorphic.js";

// One target of a polymorphic member (docs/designing/polymorphic-narrowing.md).

const fake = (options: ConstructorParameters<typeof FakeAdapter>[1] = {}) =>
  new FakeAdapter(narrowingSeed(), { models: narrowingModels, ...options });

const conditionsOf = async (where: WhereBuild<Bookable>): Promise<unknown> => {
  const adapter = fake();
  await Bookable.on(adapter).where(where).all();
  return json(adapter.lastSelect().conditions);
};

const typeIs = (type: string) => ({ operand: { column: "template_type" }, op: "eq", value: type });
const isNull = (column: string) => ({ operand: { column }, op: "isNull", value: null });

describe("is(Target) in filters", () => {
  test.each(filterCases)("$name", async ({ read, expected }) => {
    expect(await read(fake())).toEqual(expected);
  });

  test("some: the type condition beside the belongsTo's semi-join", async () => {
    expect(
      await conditionsOf((b) => b.template.is(BookableTemplate).some((t) => t.name.like("Yoga%"))),
    ).toEqual([
      {
        and: [
          typeIs("Booking::BookableTemplate"),
          {
            operand: { column: "template_id" },
            op: "in",
            subquery: {
              model: "Booking::BookableTemplate",
              table: "bookable_templates",
              select: "id",
              conditions: [{ operand: { column: "name" }, op: "like", value: "Yoga%" }],
            },
          },
        ],
      },
    ]);
  });

  test("none: a null type and a null id are spelled out", async () => {
    expect(await conditionsOf((b) => b.template.is(Service).none())).toEqual([
      {
        or: [
          isNull("template_type"),
          isNull("template_id"),
          {
            not: {
              and: [
                typeIs("Booking::Service"),
                {
                  operand: { column: "template_id" },
                  op: "in",
                  subquery: { model: "Booking::Service", table: "services", select: "id", conditions: [] },
                },
              ],
            },
          },
        ],
      },
    ]);
  });

  test("a filter that references the enclosing row is the correlated exists", async () => {
    expect(await conditionsOf((b) => b.template.is(BookableTemplate).some((t) => t.id.eq(b.id)))).toEqual([
      {
        and: [
          typeIs("Booking::BookableTemplate"),
          {
            exists: {
              model: "Booking::BookableTemplate",
              table: "bookable_templates",
              conditions: [
                { operand: { column: "id" }, op: "eq", outerColumn: "template_id", outerTable: "bookables" },
                { operand: { column: "id" }, op: "eq", outerColumn: "id", outerTable: "bookables" },
              ],
            },
          },
        ],
      },
    ]);
  });

  test("lower-uncorrelated-subqueries splits it: one round trip more, the same rows", async () => {
    const adapter = fake({
      capabilities: { correlatedSubqueries: false },
      plugins: [lowerUncorrelatedSubqueries()],
    });
    const rows = await Bookable.on(adapter)
      .where((b) => b.template.is(BookableTemplate).some((t) => t.name.eq("Yoga")))
      .all();
    expect(rows.map((row) => row.id)).toEqual([1]);
    expect(adapter.selects().map((query) => query.table)).toEqual(["bookable_templates", "bookables"]);
  });
});

describe("is(Target): refusals, by name", () => {
  const where = (build: (b: any) => any) => () => void Bookable.on(fake()).where(build);

  test("a class that is not a target of the member", () => {
    expect(where((b) => b.template.is(Studio).some())).toThrow(
      /"template"\.is\(Studio\) on Booking::Bookable: Studio is not a target.*Booking::BookableTemplate, Booking::Service/s,
    );
    expect(where((b) => b.template.is("Booking::Service").some())).toThrow(
      /"template"\.is\(\.\.\.\) on Booking::Bookable takes one of the member's target classes/,
    );
  });

  test("the member itself has no filter, column or association until it is narrowed", () => {
    for (const build of [
      (b: any) => b.template.some(),
      (b: any) => b.template.none(),
      (b: any) => b.template.name.eq("Yoga"),
    ])
      expect(where(build)).toThrow(/polymorphic member spans several tables.*is\(Target\)/s);
  });

  test("a narrowed member is not a condition by itself", () => {
    expect(where((b) => b.template.is(BookableTemplate))).toThrow(/is a member of the model, not a condition.*some\(\)/s);
    expect(where((b) => b.template)).toThrow(/is a member of the model, not a condition/);
    expect(where((b) => Model.or(b.template.is(Service), b.title.eq("x")))).toThrow(/not a condition/);
    // the same mistake one builder down
    expect(where((b) => b.enrollments.some((e: any) => e.bookable))).toThrow(/not a condition/);
  });

  test("every() with no filter", () => {
    expect(where((b) => b.template.is(Service).every())).toThrow(/every takes a target-side filter/);
  });

  test("the single-column layouts", () => {
    const adapter = new FakeAdapter(polymorphicSeed());
    expect(() => Sticker.on(adapter).where((s) => s.subject.is(Owner).some())).toThrow(
      /"subject"\.is\(Owner\) on Sticker: .*delimited layout/s,
    );
    expect(() => Badge.on(adapter).where((b) => b.subject.is(Owner).some())).toThrow(
      /"subject"\.is\(Owner\) on Badge: .*json layout/s,
    );
  });
});
