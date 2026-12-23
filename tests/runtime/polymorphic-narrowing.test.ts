import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import type { WhereBuild } from "../../src/model/Relation.js";
import Preload from "../../src/model/Preload.js";
import { lowerIncludes } from "../../src/plugins/lower-includes.js";
import { flattenScopes } from "../../src/plugins/flatten-scopes.js";
import { forwardScopes } from "../../src/plugins/forward-scopes.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { lowerScopes } from "../../src/plugins/lower-scopes.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { Bookable, BookableTemplate, ClassTagLink, Enrollment, Service, Studio, narrowingModels, narrowingSeed } from "../helpers/narrowing.js";
import { filterCases, scalarCases } from "../helpers/narrowing-cases.js";

// One target of a polymorphic member (docs/partially-implemented/polymorphic-narrowing.md).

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

describe("is(Target) in scalars", () => {
  test.each(scalarCases)("$name", async ({ read, expected }) => {
    expect(await read(fake())).toEqual(expected);
  });

  const outerType = (type: string) => ({
    outer: { table: "bookables", operand: { column: "template_type" } },
    op: "eq",
    value: type,
  });

  test("the type condition is an outer condition inside the subquery", async () => {
    const adapter = fake();
    await Bookable.on(adapter).order((b) => b.template.is(BookableTemplate).name).all();
    expect(json(adapter.lastSelect().order)).toEqual([
      {
        operand: {
          scalar: {
            model: "Booking::BookableTemplate",
            table: "bookable_templates",
            select: { operand: { column: "name" } },
            conditions: [
              { operand: { column: "id" }, op: "eq", outerColumn: "template_id", outerTable: "bookables" },
              outerType("Booking::BookableTemplate"),
            ],
          },
        },
        direction: "asc",
      },
    ]);
  });

  test("a path past the member carries it in the exists step", async () => {
    expect(await conditionsOf((b) => b.template.is(BookableTemplate).classTagLinks.count().gte(2))).toEqual([
      {
        operand: {
          scalar: {
            model: "Permissions::ClassTagLink",
            table: "class_tag_links",
            select: { agg: "count", kind: "int64" },
            conditions: [
              typeIs("Booking::BookableTemplate"),
              {
                exists: {
                  model: "Booking::BookableTemplate",
                  table: "bookable_templates",
                  conditions: [
                    { operand: { column: "id" }, op: "eq", outerColumn: "template_id", outerTable: "class_tag_links" },
                    { operand: { column: "id" }, op: "eq", outerColumn: "template_id", outerTable: "bookables" },
                    outerType("Booking::BookableTemplate"),
                  ],
                },
              },
            ],
          },
        },
        op: "gte",
        value: 2,
      },
    ]);
  });

  test("a member that is not the first step reads its type off the step's own row", async () => {
    const adapter = fake();
    await Enrollment.on(adapter).pluck((e) => e.bookable.template.is(Service).name);
    expect(json(adapter.lastSelect().projection)).toEqual({
      entries: [
        {
          key: expect.anything(),
          value: {
            scalar: {
              model: "Booking::Service",
              table: "services",
              select: { operand: { column: "name" } },
              conditions: [
                {
                  exists: {
                    model: "Booking::Bookable",
                    table: "bookables",
                    conditions: [
                      { operand: { column: "template_id" }, op: "eq", outerColumn: "id", outerTable: "services" },
                      { operand: { column: "id" }, op: "eq", outerColumn: "bookable_id", outerTable: "enrollments" },
                      typeIs("Booking::Service"),
                    ],
                  },
                },
              ],
            },
          },
        },
      ],
    });
  });

  test("the scope plugins pass the outer condition through unchanged", async () => {
    const read = async (plugins: NonNullable<Parameters<typeof fake>[0]>["plugins"]) => {
      const adapter = fake(plugins === undefined ? {} : { plugins });
      const rows = await Bookable.on(adapter)
        .where((b) => b.template.is(BookableTemplate).classTagLinks.count().gte(1))
        .order((b) => b.template.is(BookableTemplate).name)
        .all();
      expect(rows.map((row) => row.id)).toEqual([9, 1]);
      const { conditions, order } = adapter.lastSelect();
      return json({ conditions, order });
    };
    const plain = await read(undefined);
    expect(await read([flattenScopes()])).toEqual(plain);
    expect(await read([forwardScopes()])).toEqual(plain);
    expect(await read([lowerScopes({ models: narrowingModels })])).toEqual(plain);
    expect(await read([lowerUncorrelatedSubqueries()])).toEqual(plain);
  });

  test("lower-scalar-aggregates refuses it by name, before any round trip", async () => {
    const adapter = fake({ capabilities: { scalarSubqueries: false }, plugins: [lowerScalarAggregates()] });
    await expect(
      Bookable.on(adapter).where((b) => b.template.is(BookableTemplate).name.eq("Yoga")).all(),
    ).rejects.toThrow(/lower-scalar-aggregates: a singular-path column scalar/);
    await expect(
      Bookable.on(adapter).where((b) => b.template.is(BookableTemplate).classTagLinks.count().gte(2)).all(),
    ).rejects.toThrow(/lower-scalar-aggregates: this scalar is not the eq-routed single-level shape/);
    expect(adapter.selects()).toEqual([]);
  });
});

describe("a chain whose type column is pinned", () => {
  test("the excluded target is undefined on the loaded member, and its entry runs no statement", async () => {
    const adapter = fake({ plugins: [lowerIncludes()] });
    const links = await ClassTagLink.on(adapter)
      .where({ templateType: Service.modelName })
      .includes({ template: Preload.is(BookableTemplate, { studio: {} }) })
      .all();
    expect(links.map((link) => [link.template.status, link.template.is(BookableTemplate)])).toEqual(
      links.map(() => ["retired", undefined]),
    );
    expect(links.length).toBeGreaterThan(0);
    expect(adapter.selects().map((query) => query.table)).toEqual(["class_tag_links", "services"]);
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

  test("a path that comes back to the row's own table", () => {
    expect(where((b) => b.template.is(BookableTemplate).bookables.count().gte(1))).toThrow(
      /"template\.is\(Booking::BookableTemplate\)\.bookables"\.count.*would be shadowed/s,
    );
  });

  test("a polymorphic member further along a path", () => {
    expect(() => void Enrollment.on(fake()).order((e: any) => e.bookable.template.name)).toThrow(
      /"bookable\.template"\.name on Enrollment: a polymorphic member spans several tables.*is\(Target\)/s,
    );
    expect(() => void Enrollment.on(fake()).order((e: any) => e.bookable.template.is(Studio).name)).toThrow(
      /Studio is not a target/,
    );
  });

  test("every() with no filter", () => {
    expect(where((b) => b.template.is(Service).every())).toThrow(/every takes a target-side filter/);
  });

});
