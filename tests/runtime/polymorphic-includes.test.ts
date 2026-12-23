import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import { flattenScopes } from "../../src/plugins/flatten-scopes.js";
import { forwardScopes } from "../../src/plugins/forward-scopes.js";
import { lowerCompositeComparisons } from "../../src/plugins/lower-composite-comparisons.js";
import { lowerIncludes } from "../../src/plugins/lower-includes.js";
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { lowerScopes } from "../../src/plugins/lower-scopes.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import {
  Bookable,
  BookableTemplate,
  ClassTag,
  ClassTagLink,
  Service,
  Studio,
  Teacher,
  narrowingModels,
  narrowingSeed,
} from "../helpers/narrowing.js";
import { includeCases, mergeDoors, merges, observe, seen } from "../helpers/narrowing-include-cases.js";
import Statements from "../helpers/statements.js";
import { Badge, Owner, Sticker, polymorphicSeed } from "../helpers/polymorphic.js";

// `Preload.is(Target, …)` in include trees and `member.is(Target)` on the
// record (docs/partially-implemented/polymorphic-narrowing.md).

const fake = (options: ConstructorParameters<typeof FakeAdapter>[1] = {}) =>
  new FakeAdapter(narrowingSeed(), { models: narrowingModels, ...options });

/** A client whose statements cross a wire: scope calls leave as names
 * (forward-scopes), the tree travels as JSON, and the backend resolves the
 * names against its own models. */
class Client extends FakeAdapter {
  constructor(private readonly backend: FakeAdapter) {
    super({}, { models: narrowingModels, plugins: [forwardScopes()] });
  }
  override async select(query: Query.Select) {
    this.calls.push({ method: "select", query });
    return (await Statements.select(this.backend, json(query))) as { [column: string]: unknown }[];
  }
}

/** The adapters every merge and case must agree on: the in-memory walk,
 * the reference plan (lower-includes), and the plugins that rewrite an
 * include tree, on one side of a wire and on both. */
const stacks = [
  { name: "the in-memory walk", make: () => fake() },
  { name: "lower-includes", make: () => fake({ plugins: [lowerIncludes()] }) },
  {
    name: "the plugins that rewrite a tree",
    make: () =>
      fake({ plugins: [flattenScopes(), lowerCompositeComparisons(), lowerUncorrelatedSubqueries()] }),
  },
  {
    name: "scopes forwarded to a backend",
    make: () => new Client(fake({ plugins: [lowerScopes({ models: narrowingModels }), lowerIncludes()] })),
  },
] as const;

describe.each(stacks)("merging entries, on $name", ({ make }) => {
  describe.each(merges)("$name", ({ parts, expected }) => {
    test.each(mergeDoors)("through $name", async ({ load }) => {
      const adapter = make();
      const rows = await load(adapter, parts());
      const statements = adapter.calls.length;
      expect(observe(rows)).toEqual(expected);
      // every read above was served by what the merge loaded
      expect(adapter.calls).toHaveLength(statements);
    });
  });
});

describe.each(stacks)("includes, on $name", ({ make }) => {
  test.each(includeCases)("$name", async ({ read, expected }) => {
    expect(await read(make())).toEqual(expected);
  });
});

test("an entry holding a list, merged with a whole load, keeps the list's children", async () => {
  // only untyped code can write the list: the type of Preload.is takes one value
  const list = () => (Preload as any).is(Service, [Service.scopes.active, { teacher: {} }]);
  for (const trees of [[list(), {}], [{}, list()]]) {
    const adapter = fake();
    const rows: any[] = await trees
      .reduce((relation: any, template) => relation.includes({ template }), Bookable.on(adapter))
      .all();
    const statements = adapter.calls.length;
    const services = rows.map((row) => row.template?.is(Service)).filter((service) => service !== undefined);
    expect(services.length).toBeGreaterThan(0);
    for (const service of services) expect(seen(service)).toContain(service.teacherId === null ? "" : "teacher: ");
    expect(adapter.calls).toHaveLength(statements);
  }
});

describe("the include node", () => {
  const targetsOf = async (template: unknown) => {
    const adapter = fake();
    await Bookable.on(adapter)
      .includes({ template } as never)
      .all();
    return json((adapter.lastSelect().includes[0] as unknown as { targets: unknown }).targets);
  };
  const whole = [
    { type: "Booking::BookableTemplate", model: "Booking::BookableTemplate", table: "bookable_templates" },
    { type: "Booking::Service", model: "Booking::Service", table: "services" },
  ];

  test("a whole load, and an entry that asks for nothing, carry no fields", async () => {
    expect(await targetsOf({})).toEqual(whole);
    expect(await targetsOf(Preload.is(Service, {}))).toEqual(whole);
  });

  test("only the target with an entry carries them, as a belongsTo node to it would", async () => {
    const adapter = fake();
    await ClassTagLink.on(adapter).includes({ template: Preload.is(Service, { teacher: {} }) }).all();
    const [node] = adapter.lastSelect().includes;
    const [template, service] = (node as any).targets;
    expect(json(template)).toEqual(whole[0]);
    expect(json(service)).toEqual({
      ...whole[1],
      scope: null,
      conditions: [],
      children: [
        {
          key: "teacher",
          kind: "belongsTo",
          model: "Teacher",
          table: "teachers",
          foreignKey: "teacher_id",
          scope: null,
          conditions: [],
          children: [],
        },
      ],
    });
  });

  test("identical scopes of one target dedupe", async () => {
    const [, service] = (await targetsOf([
      Preload.is(Service, Service.scopes.active),
      Preload.is(Service, Service.scopes.active),
    ])) as any[];
    expect(service.scope).toEqual({ name: "active", args: [] });
    expect(service.conditions).toHaveLength(1);
  });
});

describe("one statement per target that is referenced", () => {
  test("each entry's conditions ride its own statement, and an unreferenced target runs none", async () => {
    const adapter = fake({ plugins: [lowerIncludes()] });
    await Bookable.on(adapter)
      .where({ id: [3, 4] })
      .includes({
        template: [
          Preload.is(BookableTemplate, { classTagLinks: {} }),
          Preload.is(Service, Service.scopes.active),
        ],
      })
      .all();
    expect(adapter.calls.map((call) => call.query && call.query.table)).toEqual(["bookables", "services"]);
    expect(json((adapter.calls[1]!.query as { conditions: unknown }).conditions)).toEqual([
      { and: [{ operand: { column: "status" }, op: "eq", value: "active" }] },
      { operand: { column: "id" }, op: "in", value: [1, 2] },
    ]);
  });
});

describe("the capability", () => {
  const run = (adapter: FakeAdapter, template: unknown) =>
    Bookable.on(adapter)
      .includes({ template } as never)
      .all();

  test("an adapter without it is refused an entry before any round trip, at any depth", async () => {
    const adapter = fake({ capabilities: { polymorphicTargetIncludes: false } });
    await expect(run(adapter, Preload.is(Service, { teacher: {} }))).rejects.toThrow(
      /polymorphicTargetIncludes/,
    );
    await expect(
      ClassTag.on(adapter)
        .includes({ latestLink: { template: Preload.is(Service, Service.scopes.active) } })
        .all(),
    ).rejects.toThrow(/polymorphicTargetIncludes/);
    expect(adapter.calls).toHaveLength(0);
  });

  test("a whole load needs none, and lower-includes contributes it", async () => {
    const without = { polymorphicTargetIncludes: false };
    await run(fake({ capabilities: without }), {});
    await run(fake({ capabilities: without, plugins: [lowerIncludes()] }), Preload.is(Service, { teacher: {} }));
  });

  test("the other gates see inside an entry", async () => {
    await expect(
      run(
        fake({ capabilities: { scalarSubqueries: false } }),
        Preload.is(BookableTemplate, { classTagLinks: Preload.aggregate(ClassTagLink, (l) => l.count()) }),
      ),
    ).rejects.toThrow(/scalarSubqueries/);
    await expect(
      run(
        fake({ capabilities: { scalarSubqueries: false } }),
        Preload.is(
          BookableTemplate,
          Preload.annotate(BookableTemplate, (t) => ({ n: t.classTagLinks.count() })),
        ),
      ),
    ).rejects.toThrow(/scalarSubqueries/);
  });

  test("lower-projection computes a column annotation of an entry from the rows", async () => {
    const adapter = fake({ plugins: [lowerProjection()] });
    const row = (await Bookable.on(adapter)
      .includes({
        template: Preload.is(
          BookableTemplate,
          Preload.annotate(BookableTemplate, (t) => ({ cents: t.priceCents })),
        ),
      })
      .find(1))!;
    expect(row.template?.is(BookableTemplate)?.cents).toBe(2000);
    expect(JSON.stringify(adapter.lastSelect())).not.toContain("annotations");
  });
});

describe("reading the member", () => {
  test("not included: is(Target) runs one statement when the row names it, and none when it does not", async () => {
    const adapter = fake();
    const row = (await Bookable.on(adapter).find(3))!;
    adapter.calls = [];
    expect(await row.template.is(BookableTemplate)).toBeUndefined();
    expect(await row.template.is(BookableTemplate).priced()).toBeUndefined();
    expect(adapter.calls).toHaveLength(0);
    const service = await row.template.is(Service);
    expect(service).toBeInstanceOf(Service);
    // the same handle, and the same load, each time
    expect(row.template.is(Service)).toBe(row.template.is(Service));
    await row.template.is(Service);
    expect(adapter.calls).toHaveLength(1);
  });

  test("loaded: is(Target) is one view of the record, with its scopes", async () => {
    const adapter = fake();
    const rows = await Bookable.on(adapter)
      .where({ id: [3, 5] })
      .order((r) => r.id)
      .includes({ template: {} })
      .all();
    adapter.calls = [];
    const [massage, none] = rows;
    const view = massage!.template!.is(Service)!;
    expect(view).toBeInstanceOf(Service);
    expect(view).toBe(massage!.template!.is(Service));
    expect(view.name).toBe("Massage");
    expect(seen(view.active())).toBe("Massage");
    expect(view.streamed()).toBeUndefined();
    expect(massage!.template!.is(BookableTemplate)).toBeUndefined();
    expect(none!.template).toBeUndefined();
    expect(Model.is(massage!.template, Service)).toBe(true);
    expect(adapter.calls).toHaveLength(0);
  });

  test("a scope that filters through is compares by the target's column kinds when it is served from memory", async () => {
    class Shop extends Model.define("Shop", "shops", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            lines = Association.hasMany(Line, { inverse: (l) => l.shop });
          },
      )
      .base() {}
    class Product extends Model.define("Product", "products", { id: Column.Int32, price: Column.Numeric() }).base() {}
    class Line extends Model.define("Line", "lines", {
      id: Column.Int32,
      shopId: Column.Int32.pipe(Column.foreignKey(() => Shop)),
      ...Column.PolymorphicRef.columns({ itemType: "type", itemId: "id" }, () => [Product]),
    })
      .associations(
        (Base) =>
          class extends Base {
            shop = Association.belongsTo(Shop);
            item = Association.belongsTo.polymorphic([Product]);
          },
      )
      .scope({ pricey: (q) => q.where((l) => l.item.is(Product).some((p) => p.price.gt("9.00"))) })
      .base() {}
    const adapter = new FakeAdapter(
      {
        shops: [{ id: 1 }],
        products: [{ id: 1, price: "10.00" }, { id: 2, price: "8.00" }],
        lines: [
          { id: 1, shop_id: 1, item_type: "Product", item_id: 1 },
          { id: 2, shop_id: 1, item_type: "Product", item_id: 2 },
        ],
      },
      { models: [Shop, Product, Line] },
    );
    const shop = (await Shop.on(adapter).includes({ lines: {} }).find(1))!;
    const queried = (await Line.on(adapter).pricey().all()).map((l) => l.id);
    expect(queried).toEqual([1]);
    expect((await shop.lines.pricey()).map((l) => l.id)).toEqual(queried);
  });

  test("a scoped entry: the member and the target without its scope still load on demand", async () => {
    const adapter = fake();
    const row = (await Bookable.on(adapter)
      .includes({ template: Preload.is(Service, Service.scopes.active) })
      .find(4))!;
    adapter.calls = [];
    expect(row.template.is(Service).active()).toBeUndefined();
    expect(row.template.is(BookableTemplate)).toBeUndefined();
    expect(adapter.calls).toHaveLength(0);
    // Coaching is retired, so the include did not fetch it; it exists
    expect((await row.template.is(Service))!.name).toBe("Coaching");
    expect(seen(await row.template)).toBe("Coaching");
    expect(row.template.ref).toEqual({ type: "Booking::Service", id: 2 });
  });

  test("is(Target).query anchors on the target's table, with the reference's id", async () => {
    const anchored: unknown[] = [];
    const adapter = Object.assign(fake(), {
      query: (table: string, conditions?: readonly unknown[]) => anchored.push([table, json(conditions)]),
    });
    const row = (await Bookable.on(adapter).find(3))!;
    void (row.template.is(Service) as any).query;
    void (row.template.is(BookableTemplate) as any).query;
    expect(anchored).toEqual([
      ["services", [{ operand: { column: "id" }, op: "eq", value: 1 }]],
      ["bookable_templates", [{ operand: { column: "id" }, op: "in", value: [] }]],
    ]);
  });

  test("the single-column layouts load, filter and read the same way", async () => {
    const adapter = new FakeAdapter(polymorphicSeed(), { models: [Badge, Owner, Sticker] });
    const included = await Sticker.on(adapter).includes({ subject: Preload.is(Owner, { stickers: {} }) }).all();
    const lazy = await Sticker.on(adapter).all();
    const names = (rows: readonly any[]) => rows.map((row) => row?.name);
    const fromInclude = included.map((row) => row.subject?.is(Owner));
    expect(names(fromInclude)).toEqual(names(await Promise.all(lazy.map((row) => row.subject.is(Owner)))));
    expect(fromInclude.some((owner) => owner !== undefined && owner.stickers.length > 0)).toBe(true);
  });

  test("a required member whose row is gone is drift, unless its target is scoped", async () => {
    const seed = narrowingSeed();
    seed.class_tag_links.push({ id: 9, class_tag_id: 1, template_type: "Booking::Service", template_id: 77 });
    const adapter = new FakeAdapter(seed, { models: narrowingModels });
    const load = (template: unknown) =>
      ClassTagLink.on(adapter)
        .includes({ template } as never)
        .find(9);
    await expect(load(Preload.is(Service, { teacher: {} }))).rejects.toThrow(/template/);
    await expect(load(Preload.is(BookableTemplate, BookableTemplate.scopes.priced))).rejects.toThrow(/template/);
    const row: any = await load(Preload.is(Service, Service.scopes.active));
    expect(row.template.is(Service).active()).toBeUndefined();
  });

  test("a record keeps its narrowed member through update, and drops it when the reference moves", async () => {
    const adapter = fake();
    const row = (await Bookable.on(adapter)
      .includes({ template: Preload.is(BookableTemplate, { studio: {} }) })
      .find(1))!;
    const renamed = await row.update({ title: "Monday yoga" });
    expect(seen(renamed.template?.is(BookableTemplate))).toBe("Yoga(studio: Downtown)");
    const moved = await row.update({ templateId: 3 as never });
    expect((await (moved as any).template.is(BookableTemplate)).name).toBe("Pilates");
  });
});

describe("a member a write built", () => {
  const values = { id: 90, teacherId: null, name: "new", status: "active", online: true } as const;

  test("is(Target) reads the record the payload passed, with no statement", async () => {
    const adapter = fake();
    const service = (await Service.on(adapter).find(1))!;
    const row = await Bookable.on(adapter).create({ id: 90, title: "t", template: service });
    adapter.calls = [];
    expect(row.template.id).toBe(service.id);
    expect(row.template).toBe(row.template);
    expect(row.template).toBeInstanceOf(Service);
    expect(row.template.is(Service)!.id).toBe(service.id);
    expect(row.template.is(Service)!.active()!.id).toBe(service.id);
    expect(row.template.is(BookableTemplate)).toBeUndefined();
    expect(() => row.template.is(Studio as never)).toThrow(/^"template"\.is\(Studio\) on Booking::Bookable: Studio is not a target/);
    expect(adapter.selects()).toHaveLength(0);
  });

  test("one record passed to parents of two models answers for each parent", async () => {
    const adapter = fake();
    const service = (await Service.on(adapter).find(1))!;
    const row = await Bookable.on(adapter).create({ id: 90, title: "t", template: service });
    const link = await ClassTagLink.on(adapter).create({ id: 90, classTagId: 1, template: service });
    expect(row.template).not.toBe(link.template);
    expect(() => link.template.is(Studio as never)).toThrow(/on Permissions::ClassTagLink: Studio is not a target/);
    expect(link.template.is(Service)!.id).toBe(service.id);
    expect(row.template.is(Service)!.id).toBe(service.id);
  });

  test("an inserted target, a child served its parent, and an update", async () => {
    const adapter = fake();
    const inserted = await Bookable.on(adapter).create({ id: 90, title: "t", template: Service.values(values) });
    expect(inserted.template.is(Service)!.name).toBe("new");
    const parent = await Service.on(adapter).create({ ...values, id: 92, bookables: [{ id: 91, title: "child" }] });
    expect(parent.bookables[0]!.template.is(Service)!.id).toBe(parent.id);
    expect(parent.bookables[0]!.template.is(BookableTemplate)).toBeUndefined();
    const template = (await BookableTemplate.on(adapter).find(1))!;
    const moved = await inserted.update({ template });
    expect(moved.template.is(BookableTemplate)!.id).toBe(1);
    expect(moved.template.is(Service)).toBeUndefined();
  });
});

describe("toJSON", () => {
  test("a loaded member is its record with its own entry's children; a scoped one is absent", async () => {
    const adapter = fake();
    const rows = await Bookable.on(adapter)
      .where({ id: [1, 3, 5] })
      .order((r) => r.id)
      .includes({ template: Preload.is(BookableTemplate, { studio: {} }) })
      .all();
    expect(rows.map((row) => row.toJSON().template)).toEqual([
      { id: 1, studioId: 1, name: "Yoga", priceCents: 2000, studio: { id: 1, name: "Downtown" } },
      { id: 1, teacherId: 1, name: "Massage", status: "active", online: false },
      null,
    ]);
    const scoped = (await Bookable.on(adapter)
      .includes({ template: Preload.is(Service, Service.scopes.active) })
      .find(3))!;
    expect("template" in scoped.toJSON()).toBe(false);
  });
});

describe("refusals, by name", () => {
  const load = async (includes: unknown) =>
    await Bookable.on(fake())
      .includes(includes as never)
      .all();

  test.each([
    ["a class that is not a target", { template: (Preload as any).is(Studio, {}) }, /Preload\.is\(Studio, …\).*not one of the member's targets \(Booking::BookableTemplate, Booking::Service\)/],
    ["an object keyed by hand", { template: { "Booking::Service": {} } }, /write Preload\.is\(Booking::Service, value\)/],
    [
      "an object keyed by hand, merged with an entry",
      { template: [{ "Booking::Service": {} }, Preload.is(BookableTemplate, {})] },
      /write Preload\.is\(Booking::Service, value\)/,
    ],
    ["a child on the member", { template: { studio: {} } }, /spans several models.*Preload\.is\(Target, value\)/],
    ["a scope on the member", { template: Service.scopes.active }, /spans several models/],
    ["a scope on the member beside an entry", { template: [Service.scopes.active, Preload.is(Service, {})] }, /Preload\.is\(Target, scope\)/],
    ["an annotation on the member", { template: Preload.annotate(Service, (s) => ({ n: s.name })) }, /spans several models/],
    ["an aggregate on the member", { template: Preload.aggregate(Service, (s) => s.count()) }, /cannot carry an aggregate preload/],
    ["an aggregate as an entry", { template: (Preload as any).is(Service, Preload.aggregate(Service, (s) => s.count())) }, /cannot be an aggregate preload/],
    ["an unknown child inside an entry", { template: (Preload as any).is(Service, { studio: {} }) }, /Unknown association "studio" on model Booking::Service/],
    ["an entry on a member with one target", { enrollments: Preload.is(Service, {}) }, /"enrollments" on model Booking::Bookable has one target/],
    ["an entry in place of a tree", Preload.is(Service, {}), /value of a polymorphic member, not an include tree/],
  ])("%s", async (_name, includes, message) => {
    await expect(load(includes)).rejects.toThrow(message as RegExp);
  });

  test("a target with a method named is", async () => {
    class Judge extends Model.define("Judge", "judges", { id: Column.Int32 }).base() {
      is(role: string) {
        return role === "judge";
      }
    }
    class Verdict extends Model.define("Verdict", "verdicts", {
      id: Column.Int32,
      ...Column.PolymorphicRef.columns({ byType: "type", byId: "id" }, () => [Judge]),
    })
      .associations(
        (Base) =>
          class extends Base {
            by = Association.belongsTo.polymorphic([Judge]);
          },
      )
      .base() {}
    const adapter = new FakeAdapter({ judges: [], verdicts: [] }, { models: [Judge, Verdict] });
    await expect(Verdict.on(adapter).includes({ by: {} }).all()).rejects.toThrow(
      /"by" on Verdict: Judge has a method or getter named "is"/,
    );
  });

  test("Preload.is without a class or a value", () => {
    expect(() => (Preload as any).is("Service", {})).toThrow(/must be a model class/);
    expect(() => (Preload as any).is(Service)).toThrow(/write Preload\.is\(Booking::Service, \{\}\)/);
  });

  test("member.is() with a class that is not a target, loaded or not", async () => {
    const bare: any = await Bookable.on(fake()).find(1);
    const loaded: any = await Bookable.on(fake()).includes({ template: {} }).find(1);
    for (const row of [bare, loaded]) {
      expect(() => row.template.is(Studio)).toThrow(/Studio is not a target of the member/);
      expect(() => row.template.is("Studio")).toThrow(/takes one of the member's target classes/);
    }
  });

  test("the name `is` for a column, a scope, an association or an annotation", async () => {
    expect(() => Model.define("X", "xs", { id: Column.Int32, is: Column.String } as never)).toThrow(/Column "is"/);
    expect(() =>
      Model.define("X", "xs", { id: Column.Int32 }).scope({ is: (q: any) => q } as never),
    ).toThrow(/Scope "is"/);
    class Named extends Model.define("Named", "named", { id: Column.Int32, teacherId: Column.Int32.pipe(Column.foreignKey(() => Teacher)) })
      .associations(
        (Base) =>
          class extends Base {
            is = Association.belongsTo(Teacher, { foreignKey: () => this.teacherId });
          },
      )
      .base() {}
    expect(() => Named.on(fake())).toThrow(/Association "is" on model Named/);
    await expect(
      Service.on(fake())
        .includes(Preload.annotate(Service, (s) => ({ is: s.name })) as never)
        .all(),
    ).rejects.toThrow(/annotation "is"/);
  });
});
