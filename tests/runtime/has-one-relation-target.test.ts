import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import Preload from "../../src/model/Preload.js";
import Reflect_ from "../../src/model/Reflect.js";
import { stateOf } from "../../src/model/Relation.js";
import Matcher from "../../src/query/Matcher.js";
import Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { codeSplit } from "../helpers/codeSplit.js";
import Statements from "../helpers/statements.js";
import { flattenScopes } from "../../src/plugins/flatten-scopes.js";
import { forwardScopes } from "../../src/plugins/forward-scopes.js";
import { lowerCompositeComparisons } from "../../src/plugins/lower-composite-comparisons.js";
import { lowerIncludes } from "../../src/plugins/lower-includes.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { lowerScopes } from "../../src/plugins/lower-scopes.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import {
  Branch,
  Company,
  Folder,
  Remark,
  Sheet,
  Shelf,
  Template,
  Version,
  memoModels,
  memoSeed,
  pickModels,
  pickSeed,
} from "../helpers/picks.js";

// A hasOne whose target is a relation (docs/implemented/has-one-relation-target.md):
// the member is the first row of that query among the parent's rows, `id`
// the final tie-break. Every form here runs on the in-memory adapter, whose
// picks go through the matcher; tests/integration/kysely.test.ts runs the
// same forms on real SQL and compares.

const fake = (options?: ConstructorParameters<typeof FakeAdapter>[1]) =>
  new FakeAdapter(pickSeed(), { models: pickModels, ...options });

const byId = <T extends { readonly id: number }>(records: readonly T[]): T[] =>
  [...records].sort((a, b) => a.id - b.id);

describe("reflection", () => {
  test("the descriptor says whether the member is a first row; the order states NULL placement and ends in id", () => {
    const meta = Reflect_.of(Company);
    const primary = meta.associations.get("primaryBranch")!;
    const oldest = meta.associations.get("oldestBranch")!;
    expect(primary.kind === "hasOne" && primary.first).toBe(true);
    // a declared bare `id` entry is already the tie-break
    expect(Reflect_.relationTarget(Company, "primaryBranch", primary)).toEqual({
      conditions: [],
      first: { order: [{ operand: { column: "id" }, direction: "asc" }] },
    });
    expect(Reflect_.relationTarget(Company, "oldestBranch", oldest)!.first!.order).toEqual([
      { operand: { column: "opened" }, direction: "asc" },
      { operand: { column: "id" }, direction: "asc" },
    ]);
    // a model class is not a relation target
    const plain = Reflect_.of(Template).associations.get("plain")!;
    expect(plain.kind === "hasOne" && plain.first).toBe(false);
    expect(Reflect_.relationTarget(Template, "plain", plain)).toBeUndefined();
    // a relation with no order: conditions, and no first row
    const saved = Reflect_.of(Template).associations.get("savedVersion")!;
    expect(saved.kind === "hasOne" && saved.first).toBe(false);
    expect(json(Reflect_.relationTarget(Template, "savedVersion", saved))).toEqual({
      conditions: [{ not: { operand: { column: "saved_at" }, op: "isNull", value: null } }],
    });
  });

  test("scope calls, where and several order calls become the member's conditions and order", () => {
    const draft = Reflect_.of(Template).associations.get("draftVersion")!;
    expect(json(Reflect_.relationTarget(Template, "draftVersion", draft))).toEqual({
      conditions: [{ and: [{ operand: { column: "saved_at" }, op: "isNull", value: null }] }],
      first: {
        order: [
          { operand: { column: "created_at" }, direction: "desc" },
          { operand: { column: "id" }, direction: "asc" },
        ],
      },
    });
    const longest = Reflect_.of(Template).associations.get("longest")!;
    expect(json(Reflect_.relationTarget(Template, "longest", longest))).toEqual({
      conditions: [{ operand: { column: "body" }, op: "like", value: "long%" }],
      first: {
        order: [
          { operand: { column: "rank" }, direction: "desc", nulls: "last" },
          { operand: { column: "created_at" }, direction: "asc" },
          { operand: { column: "id" }, direction: "asc" },
        ],
      },
    });
    // an explicit placement is kept
    const nullsFirst = Reflect_.of(Template).associations.get("rankedNullsFirst")!;
    expect(Reflect_.relationTarget(Template, "rankedNullsFirst", nullsFirst)!.first!.order[0]).toEqual({
      operand: { column: "rank" },
      direction: "asc",
      nulls: "first",
    });
  });

  test("a NULL placement written on a non-nullable column is dropped: there is nothing to place", () => {
    class Depot extends Model.define("PickDepot", "pick_depots", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            latest = Association.hasOne(
              Crane.order((c) => c.built, "desc", { nulls: "first" }).order((c) => c.retired, "asc", { nulls: "first" }),
              { inverse: (c) => c.depot },
            );
          },
      )
      .base() {}
    class Crane extends Model.define("PickCrane", "pick_cranes", {
      id: Column.Int32,
      depotId: Column.Int32,
      built: Column.Int32,
      retired: Column.Nullable(Column.Int32),
    })
      .associations(
        (Base) =>
          class extends Base {
            depot = Association.belongsTo(Depot);
          },
      )
      .base() {}
    expect(Reflect_.relationTarget(Depot, "latest", Reflect_.of(Depot).associations.get("latest")!)!.first!.order).toEqual([
      { operand: { column: "built" }, direction: "desc" },
      { operand: { column: "retired" }, direction: "asc", nulls: "first" },
      { operand: { column: "id" }, direction: "asc" },
    ]);
  });

  test("two models that pick from each other each build one reflection instance", () => {
    let leftBuilt = 0;
    let rightBuilt = 0;
    class Left extends Model.define("PickLeft", "pick_lefts", {
      id: Column.Int32,
      rightId: Column.Nullable(Column.Int32),
    })
      .associations(
        (Base) =>
          class extends Base {
            right = Association.belongsTo(Right);
            firstRight = Association.hasOne(
              (leftBuilt++, Right.order((r) => r.id)),
              { inverse: (r) => r.left },
            );
          },
      )
      .base() {}
    class Right extends Model.define("PickRight", "pick_rights", {
      id: Column.Int32,
      leftId: Column.Nullable(Column.Int32),
    })
      .associations(
        (Base) =>
          class extends Base {
            left = Association.belongsTo(Left);
            firstLeft = Association.hasOne(
              (rightBuilt++, Left.order((l) => l.id, "desc")),
              { inverse: (l) => l.right },
            );
          },
      )
      .base() {}
    expect([...Reflect_.of(Left).associations.keys()]).toEqual(["right", "firstRight"]);
    expect([...Reflect_.of(Right).associations.keys()]).toEqual(["left", "firstLeft"]);
    expect([leftBuilt, rightBuilt]).toEqual([1, 1]);
    expect(Reflect_.hasForeignKey(Left, "firstRight", Reflect_.of(Left).associations.get("firstRight") as never, Right)).toBe("left_id");
  });
});

describe("records do not rebuild the target", () => {
  test("the query in the field initializer is built for reflection only, not once per record", async () => {
    let built = 0;
    class Hive extends Model.define("PickHive", "pick_hives", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            queen = Association.hasOne(
              Bee.where((b) => (built++, b.rank.gte(0))).order((b) => b.rank, "desc"),
              { inverse: (b) => b.hive },
            );
          },
      )
      .base() {
      // a relation built in the class BODY is a real one, per record
      bees = Bee.where({ hiveId: 1 });
    }
    class Bee extends Model.define("PickBee", "pick_bees", {
      id: Column.Int32,
      hiveId: Column.Int32.pipe(Column.foreignKey(() => Hive)),
      rank: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            hive = Association.belongsTo(Hive);
          },
      )
      .base() {}
    const hives = new FakeAdapter(
      {
        pick_hives: Array.from({ length: 50 }, (_, index) => ({ id: index + 1 })),
        pick_bees: [
          { id: 1, hive_id: 1, rank: 1 },
          { id: 2, hive_id: 1, rank: 9 },
        ],
      },
      { models: [Hive, Bee] },
    );
    const loaded = await Hive.on(hives).order((h) => h.id).includes({ queen: {} }).all();
    expect(loaded.length).toBe(50);
    expect(loaded[0]!.queen?.id).toBe(2);
    expect((await loaded[1]!.include({ queen: {} })).queen).toBeUndefined();
    // the target is built when the member is used (reflection, each
    // include), never once per record: 50 records added no build
    const afterLoads = built;
    expect(afterLoads).toBeLessThan(10);
    await Hive.on(hives).all();
    await Hive.on(hives).all();
    expect(built).toBe(afterLoads);
    // the body's relation is real on every record
    expect(stateOf(loaded[0]!.bees)?.conditions).toEqual([{ operand: { column: "hive_id" }, op: "eq", value: 1 }]);
    // and a relation built afterwards, outside any construction, is real
    expect((await Bee.on(hives).order((b) => b.rank).all()).length).toBe(2);
  });
});

describe("an association step's initializers run for reflection only", () => {
  test("records, write drafts and hooks never run them", async () => {
    let ran = 0;
    const seen: unknown[] = [];
    class Crate extends Model.define("PickCrate", "pick_crates", { id: Column.Int32, label: Column.String })
      .associations(
        (Base) =>
          class extends Base {
            items = (ran++, Association.hasMany(Item, { inverse: (i) => i.crate }));
            top = (ran++, Association.hasOne(Item.order((i) => i.id), { inverse: (i) => i.crate }));
          },
      )
      .hooks({
        beforeUpdate: (draft) => {
          // a draft is an instance of the class: its columns are there,
          // and no association descriptor is
          seen.push(draft.label, Object.keys(draft).sort());
          return undefined;
        },
      })
      .base() {
      shout() {
        return this.label.toUpperCase();
      }
    }
    class Item extends Model.define("PickItem", "pick_items", { id: Column.Int32, crateId: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            crate = Association.belongsTo(Crate);
          },
      )
      .base() {}
    const crates = new FakeAdapter(
      {
        pick_crates: Array.from({ length: 30 }, (_, index) => ({ id: index + 1, label: "c" })),
        pick_items: [
          { id: 2, crate_id: 1 },
          { id: 1, crate_id: 1 },
        ],
      },
      { models: [Crate, Item] },
    );
    const loaded = await Crate.on(crates).order((c) => c.id).includes({ top: {}, items: {} }).all();
    expect(ran).toBe(2); // once each, for the reflection instance
    expect(loaded[0]!.top?.id).toBe(1);
    expect(loaded[0]!.items.length).toBe(2);
    // the record is a full instance of the class: prototype, methods, handles
    expect(loaded[0]).toBeInstanceOf(Crate);
    expect(loaded[0]!.shout()).toBe("C");
    expect((await (await Crate.on(crates).first())!.top)?.id).toBe(1);
    const updated = await loaded[1]!.update({ label: "d" });
    expect(updated.label).toBe("d");
    expect(seen).toEqual(["d", ["id", "label"]]);
    expect(ran).toBe(2);
  });

  test("a terminal or a write static inside a step is refused by name, not run and not silently ignored", () => {
    const build = (name: string, inside: (model: any) => unknown) => {
      class Probe extends Model.define(name, "pick_probes", { id: Column.Int32 })
        .associations(
          (Base) =>
            class extends Base {
              companies = (inside(Company), Association.hasMany(Branch, { inverse: (b) => b.company as never }));
            },
        )
        .base() {}
      return Probe;
    };
    for (const method of ["count", "find", "first", "all", "create", "updateAll", "deleteAll", "pluck"])
      expect(() => Reflect_.of(build(`PickProbe_${method}`, (model) => model[method]({})))).toThrow(
        new RegExp(`Company\\.${method}\\(\\.\\.\\.\\) was called inside an \\.associations step`),
      );
    // the relation-starting statics record; nothing is built or run, so
    // the callback is never called (the probe's own association is
    // refused afterwards for its inverse, which is not the point here)
    for (const method of ["where", "order", "limit", "relation"]) {
      let called = false;
      expect(() =>
        Reflect_.of(build(`PickProbe_${method}`, (model) => model[method](() => ((called = true), {})))),
      ).toThrow(/targets Company, not PickProbe_/);
      expect(called).toBe(false);
    }
  });
});

describe("a polymorphic inverse, declared by a trait", () => {
  const adapter = () => new FakeAdapter(memoSeed(), { models: memoModels });

  test("each host picks among its own memos: the type condition rides beside the pick", async () => {
    const memos = adapter();
    const folders = byId(await Folder.on(memos).includes({ latestMemo: {}, latestStarred: {} }).all());
    expect(folders.map((f) => [f.latestMemo?.id, f.latestStarred?.id])).toEqual([
      [3, 1],
      [undefined, undefined],
    ]);
    expect(json(memos.lastSelect().includes[0])).toMatchObject({
      key: "latestMemo",
      kind: "hasOne",
      foreignKey: "subject_id",
      conditions: [{ operand: { column: "subject_type" }, op: "eq", value: "Folder" }],
      order: [{ operand: { column: "id" }, direction: "desc" }],
      first: {},
    });
    // shelf 1 shares its id with folder 1
    const shelf = (await Shelf.on(memos).includes({ latestMemo: {}, latestStarred: {} }).first())!;
    expect([shelf.latestMemo?.id, shelf.latestStarred?.id]).toEqual([4, 4]);
  });

  test("lazy load, where, order and some(filter) through the member", async () => {
    const memos = adapter();
    const folder = (await Folder.on(memos).where({ id: 1 }).first())!;
    expect((await folder.latestMemo)?.id).toBe(3);
    expect((await folder.latestStarred)?.id).toBe(1);
    expect((await Folder.on(memos).where((f) => f.latestMemo.text.eq("newest")).all()).map((f) => f.id)).toEqual([1]);
    expect((await Shelf.on(memos).where((s) => s.latestMemo.text.eq("newest")).all()).length).toBe(0);
    expect((await Folder.on(memos).where((f) => f.latestMemo.some((m) => m.starred.eq(true))).all()).length).toBe(0);
    expect((await Shelf.on(memos).where((s) => s.latestMemo.some((m) => m.starred.eq(true))).all()).length).toBe(1);
    expect(
      (await Folder.on(memos).order((f) => f.latestMemo.id, "asc", { nulls: "first" }).all()).map((f) => f.id),
    ).toEqual([2, 1]);
  });
});

describe("target rules, refused by name at first reflection", () => {
  const owner = (name: string, target: () => unknown) => {
    class Child extends Model.define(`${name}Child`, "rule_children", {
      id: Column.Int32,
      ownerId: Column.Int32,
      n: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            owner = Association.belongsTo(Owner);
            siblings = Association.hasMany(Sibling, { inverse: (s) => s.child });
          },
      )
      .base() {}
    class Sibling extends Model.define(`${name}Sibling`, "rule_siblings", {
      id: Column.Int32,
      childId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            child = Association.belongsTo(Child);
          },
      )
      .base() {}
    const build = target as unknown as (child: typeof Child) => never;
    class Owner extends Model.define(name, "rule_owners", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            first = (Association.hasOne as any)(build(Child), { inverse: (c: any) => c.owner });
          },
      )
      .base() {}
    return Owner;
  };

  test("a limit", () => {
    const Owner = owner("RuleLimit", ((Child: any) => Child.order((c: any) => c.n).limit(1)) as never);
    expect(() => Reflect_.of(Owner)).toThrow(/"first" on RuleLimit: the hasOne target carries a limit/);
  });
  test("an offset", () => {
    const Owner = owner("RuleOffset", ((Child: any) => Child.offset(1)) as never);
    expect(() => Reflect_.of(Owner)).toThrow(/carries an offset/);
  });
  test("includes", () => {
    const Owner = owner("RuleIncludes", ((Child: any) => Child.includes({ owner: {} })) as never);
    expect(() => Reflect_.of(Owner)).toThrow(/carries includes or annotations/);
  });
  test("an adapter bound with .on", () => {
    const Owner = owner("RuleOn", ((Child: any) => Child.on(new FakeAdapter({})).order((c: any) => c.n)) as never);
    expect(() => Reflect_.of(Owner)).toThrow(/bound to an adapter/);
  });
  test("an order over an association value", () => {
    const Owner = owner("RuleScalar", ((Child: any) => Child.order((c: any) => c.siblings.count())) as never);
    expect(() => Reflect_.of(Owner)).toThrow(/ordered by an association value/);
  });
  test("a relation on belongsTo or via is refused at the declaration", () => {
    const form = /A relation as an association target is the form of Association.hasOne and Association.hasMany/;
    expect(() => (Association.belongsTo as any)(Branch.order((b) => b.id))).toThrow(form);
    expect(() => (Association.via as any)(Branch.order((b) => b.id), (b: any) => [b.company, b.company])).toThrow(form);
  });
  test("a query target with through is refused at the declaration", () => {
    expect(() =>
      (Association.hasOne as any)(Branch.order((b) => b.id), {
        through: Association.via(Branch, (b) => [b.company, b.company]),
      }),
    ).toThrow(/a relation target cannot be combined with through/);
  });
});

describe("preload", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = fake();
  });

  test("each parent gets the first row of its target; a parent with none gets undefined", async () => {
    const companies = byId(
      await Company.on(adapter)
        .includes({ primaryBranch: {}, oldestBranch: {}, newestBranch: {} })
        .all(),
    );
    expect(companies.map((c) => c.primaryBranch?.id)).toEqual([10, 20, undefined]);
    // company 1's branches 12 and 11 tie on `opened`: the lower id wins
    expect(companies.map((c) => c.oldestBranch?.id)).toEqual([11, 21, undefined]);
    expect(companies.map((c) => c.newestBranch?.id)).toEqual([10, 20, undefined]);
  });

  test("the include node carries the target's conditions and the pick", async () => {
    await Template.on(adapter).includes({ draftVersion: {} }).all();
    expect(json(adapter.lastSelect().includes)).toEqual([
      {
        key: "draftVersion",
        kind: "hasOne",
        model: "Version",
        table: "versions",
        foreignKey: "template_id",
        scope: null,
        conditions: [{ and: [{ operand: { column: "saved_at" }, op: "isNull", value: null }] }],
        children: [],
        // the node's one order, and the mark that its first row is taken
        order: [
          { operand: { column: "created_at" }, direction: "desc" },
          { operand: { column: "id" }, direction: "asc" },
        ],
        first: {},
      },
    ]);
  });

  test("scope, descending order, tie on the order column, nullable order column, ad hoc where", async () => {
    const templates = byId(
      await Template.on(adapter)
        .includes({ draftVersion: {}, firstDraft: {}, lowestRanked: {}, rankedNullsFirst: {}, longest: {} })
        .all(),
    );
    expect(templates.map((t) => t.draftVersion?.id)).toEqual([4, 5, undefined, undefined]);
    expect(templates.map((t) => t.firstDraft?.id)).toEqual([2, 5, undefined, undefined]);
    // Postgres sorts NULL last ascending: template 1 picks rank 2 (version 1)
    expect(templates.map((t) => t.lowestRanked?.id)).toEqual([1, 5, undefined, 7]);
    expect(templates.map((t) => t.rankedNullsFirst?.id)).toEqual([2, 5, undefined, 7]);
    expect(templates.map((t) => t.longest?.id)).toEqual([4, 5, undefined, undefined]);
  });

  test("NULL placement is stated in the IR, so the first row is the same under every dialect", async () => {
    for (const dialect of ["postgres", "mysql", "sqlite"] as const) {
      const templates = byId(await Template.on(fake({ dialect })).includes({ lowestRanked: {} }).all());
      // NULLs last: template 1's first row is rank 2 (version 1), not the NULL rank
      expect(templates.map((t) => t.lowestRanked?.id)).toEqual([1, 5, undefined, 7]);
    }
  });

  test("children load beneath the picked row", async () => {
    const templates = byId(
      await Template.on(adapter)
        .includes({ draftVersion: { remarks: {}, template: {} } })
        .all(),
    );
    expect(templates[0]!.draftVersion!.remarks.map((r) => r.text).sort()).toEqual(["good", "more"]);
    expect(templates[0]!.draftVersion!.template.name).toBe("Welcome");
    expect(templates[1]!.draftVersion!.remarks.map((r) => r.id)).toEqual([4]);
  });

  test("the reference plan sends one statement per node, with Select.pick", async () => {
    const lowered = fake({ plugins: [lowerIncludes()] });
    const companies = byId(await Company.on(lowered).includes({ oldestBranch: { rooms: {} } }).all());
    expect(companies.map((c) => c.oldestBranch?.id)).toEqual([11, 21, undefined]);
    expect(companies[1]!.oldestBranch!.rooms.length).toBe(3);
    const statements = lowered.selects();
    expect(statements.map((s) => s.table)).toEqual(["companies", "branches", "rooms"]);
    expect(json(statements[1])).toEqual({
      type: "select",
      model: "Branch",
      table: "branches",
      conditions: [{ operand: { column: "company_id" }, op: "in", value: [1, 2, 3] }],
      order: [],
      includes: [],
      first: {
        per: "company_id",
        order: [
          { operand: { column: "opened" }, direction: "asc" },
          { operand: { column: "id" }, direction: "asc" },
        ],
      },
    });
    // only the picked branches' rooms are asked for
    expect([...(statements[2]!.conditions[0] as { value: number[] }).value].sort()).toEqual([11, 21]);
  });

  test("Preload.spec, Preload.fn, record.include and Model.include treat it as any hasOne", async () => {
    const spec = Preload.spec(Template, { draftVersion: {} });
    const body = Preload.fn(spec, (t) => t.draftVersion?.body ?? null);
    const loaded = byId(await Template.on(adapter).includes(spec).all());
    expect(loaded.map(body)).toEqual(["long b", "long d", null, null]);
    const bare = byId(await Template.on(adapter).all());
    const one = await bare[0]!.include({ draftVersion: {} });
    expect(one.draftVersion?.id).toBe(4);
    const many = await Template.include(bare, { draftVersion: {} });
    expect(many.map((t) => t.draftVersion?.id)).toEqual([4, 5, undefined, undefined]);
  });

  test("a scoped include is the first row, if it is in the scope", async () => {
    // lowestRanked: template 1 → version 1 (saved), template 2 → version 5
    // (a draft), template 4 → version 7 (saved)
    const templates = byId(
      await Template.on(adapter)
        .includes({ lowestRanked: Model.scoped(Version.scopes.drafts, {}) })
        .all(),
    );
    expect(templates.map((t) => t.lowestRanked.drafts()?.id)).toEqual([undefined, 5, undefined, undefined]);
    // the scope's condition applies after the first row is taken
    expect(json(adapter.lastSelect().includes[0])).toMatchObject({
      key: "lowestRanked",
      conditions: [],
      order: [
        { operand: { column: "rank" }, direction: "asc", nulls: "last" },
        { operand: { column: "id" }, direction: "asc" },
      ],
      first: { filter: [{ and: [{ operand: { column: "saved_at" }, op: "isNull", value: null }] }] },
    });
    // the reference plan carries the filter on the child statement
    const lowered = fake({ plugins: [lowerIncludes()] });
    const viaPlan = byId(
      await Template.on(lowered)
        .includes({ lowestRanked: Model.scoped(Version.scopes.drafts, {}) })
        .all(),
    );
    expect(viaPlan.map((t) => t.lowestRanked.drafts()?.id)).toEqual([undefined, 5, undefined, undefined]);
    expect(lowered.selects()[1]!.first?.filter?.length).toBe(1);
  });

  test("a scope call on the member is the first row, if it is in the scope: loaded and lazy agree", async () => {
    const loaded = byId(await Template.on(adapter).includes({ lowestRanked: {} }).all());
    // served from the loaded row, in memory
    const before = adapter.calls.length;
    expect(loaded.map((t) => t.lowestRanked?.drafts()?.id)).toEqual([undefined, 5, undefined, undefined]);
    expect(adapter.calls.length).toBe(before);
    const lazy = byId(await Template.on(adapter).all());
    const ids: (number | undefined)[] = [];
    for (const template of lazy) ids.push((await template.lowestRanked.drafts())?.id);
    expect(ids).toEqual([undefined, 5, undefined, undefined]);
    // one statement: the row is named by the first row's id, then the scope
    expect(json(adapter.lastSelect().conditions)).toEqual([
      {
        operand: {
          scalar: {
            model: "Version",
            table: "versions",
            first: {
              order: [
                { operand: { column: "rank" }, direction: "asc", nulls: "last" },
                { operand: { column: "id" }, direction: "asc" },
              ],
            },
            select: { operand: { column: "id" } },
            conditions: [{ operand: { column: "template_id" }, op: "eq", value: 4 }],
          },
        },
        op: "eq",
        outerColumn: "id",
        outerTable: "versions",
      },
      { and: [{ operand: { column: "saved_at" }, op: "isNull", value: null }] },
    ]);
  });

  test("a relation with no order is an ordinary hasOne over its rows: loads, filters, and takes writes", async () => {
    const templates = byId(await Template.on(adapter).includes({ savedVersion: {} }).all());
    expect(templates.map((t) => t.savedVersion?.id)).toEqual([1, undefined, undefined, 7]);
    expect(adapter.lastSelect().includes[0]).not.toHaveProperty("first");
    expect((await (await Template.on(adapter).where({ id: 4 }).first())!.savedVersion)?.id).toBe(7);
    expect(
      byId(await Template.on(adapter).where((t) => t.savedVersion.body.eq("plain")).all()).map((t) => t.id),
    ).toEqual([4]);
    // not a first row: two rows under the path are the existing loud error
    const twoSaved = fake();
    twoSaved.tables["versions"]!.push({
      id: 9, template_id: 1, body: "again", rank: null,
      saved_at: "2026-01-06T00:00:00Z", created_at: "2026-01-06T00:00:00Z",
    });
    await expect(Template.on(twoSaved).where((t) => t.savedVersion.body.eq("x")).all()).rejects.toThrow(/returned 2 rows/);
    // writes work, as for a model-class target
    const bare = (await Template.on(adapter).where({ id: 2 }).first())!;
    const created = await bare.savedVersion.create({ body: "new", rank: null, savedAt: Temporal.Now.instant(), createdAt: Temporal.Now.instant() });
    expect(created.templateId).toBe(2);
  });

  test("a required member with no picked row is decode drift", async () => {
    class Shelf extends Model.define("PickShelf", "pick_shelves", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            top = Association.hasOne.required(Book.order((b) => b.title), { inverse: (b) => b.shelf });
          },
      )
      .base() {}
    class Book extends Model.define("PickBook", "pick_books", {
      id: Column.Int32,
      shelfId: Column.Int32.pipe(Column.foreignKey(() => Shelf)),
      title: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            shelf = Association.belongsTo(Shelf);
          },
      )
      .base() {}
    const shelves = new FakeAdapter(
      {
        pick_shelves: [{ id: 1 }, { id: 2 }],
        pick_books: [
          { id: 1, shelf_id: 1, title: "b" },
          { id: 2, shelf_id: 1, title: "a" },
        ],
      },
      { models: [Shelf, Book] },
    );
    const full = await Shelf.on(shelves).where({ id: 1 }).includes({ top: {} }).first();
    // required: the member is the record itself, never undefined
    expect(full!.top.title).toBe("a");
    await expect(Shelf.on(shelves).includes({ top: {} }).all()).rejects.toThrow(/MissingRequiredAssociation|required/i);
    const empty = (await Shelf.on(shelves).where({ id: 2 }).first())!;
    await expect(empty.top).rejects.toThrow(/MissingRequiredAssociation|required/i);
  });
});

describe("lazy load", () => {
  test("one ordered select, limit 1, with the target's conditions", async () => {
    const adapter = fake();
    const template = (await Template.on(adapter).where({ id: 1 }).first())!;
    const draft = await template.draftVersion;
    expect(draft?.id).toBe(4);
    expect(json(adapter.lastSelect())).toEqual({
      type: "select",
      model: "Version",
      table: "versions",
      conditions: [
        { operand: { column: "template_id" }, op: "eq", value: 1 },
        { and: [{ operand: { column: "saved_at" }, op: "isNull", value: null }] },
      ],
      order: [
        { operand: { column: "created_at" }, direction: "desc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
      includes: [],
      limit: 1,
    });
    const bare = (await Template.on(adapter).where({ id: 3 }).first())!;
    expect(await bare.draftVersion).toBeUndefined();
  });

  test("lazy and preloaded agree for every member and parent", async () => {
    const adapter = fake();
    const loaded = byId(
      await Template.on(adapter)
        .includes({ draftVersion: {}, firstDraft: {}, lowestRanked: {}, rankedNullsFirst: {}, longest: {} })
        .all(),
    );
    const lazy = byId(await Template.on(adapter).all());
    for (const [index, template] of lazy.entries()) {
      expect((await template.draftVersion)?.id).toBe(loaded[index]!.draftVersion?.id);
      expect((await template.firstDraft)?.id).toBe(loaded[index]!.firstDraft?.id);
      expect((await template.lowestRanked)?.id).toBe(loaded[index]!.lowestRanked?.id);
      expect((await template.rankedNullsFirst)?.id).toBe(loaded[index]!.rankedNullsFirst?.id);
      expect((await template.longest)?.id).toBe(loaded[index]!.longest?.id);
    }
  });
});

describe("where, order and annotations through the member", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = fake();
  });

  test("a column of the picked row is a scalar with pick", async () => {
    const templates = await Template.on(adapter)
      .where((t) => t.draftVersion.body.eq("long b"))
      .all();
    expect(templates.map((t) => t.id)).toEqual([1]);
    expect(json(adapter.lastSelect().conditions)).toEqual([
      {
        operand: {
          scalar: {
            model: "Version",
            table: "versions",
            first: {
              order: [
                { operand: { column: "created_at" }, direction: "desc" },
                { operand: { column: "id" }, direction: "asc" },
              ],
            },
            select: { operand: { column: "body" } },
            conditions: [
              { operand: { column: "template_id" }, op: "eq", outerColumn: "id", outerTable: "templates" },
              { and: [{ operand: { column: "saved_at" }, op: "isNull", value: null }] },
            ],
          },
        },
        op: "eq",
        value: "long b",
      },
    ]);
  });

  test("many candidate rows are not an error, and the value is the picked row's, not any row's", async () => {
    // template 1 has a draft with body "short" (version 2), but it is not
    // the picked draft
    expect(
      (await Template.on(adapter).where((t) => t.draftVersion.body.eq("short")).all()).map((t) => t.id),
    ).toEqual([]);
    expect(
      byId(await Company.on(adapter).where((c) => c.oldestBranch.city.eq("Tromso")).all()).map((c) => c.id),
    ).toEqual([1]);
    // no picked row: the scalar is NULL
    expect(
      byId(await Template.on(adapter).where((t) => t.draftVersion.body.isNull()).all()).map((t) => t.id),
    ).toEqual([3, 4]);
  });

  test("order by a column of the picked row", async () => {
    const companies = await Company.on(adapter)
      .order((c) => c.newestBranch.opened, "desc", { nulls: "last" })
      .all();
    expect(companies.map((c) => c.id)).toEqual([2, 1, 3]);
  });

  test("annotate and pluck read the picked row", async () => {
    const annotated = byId(
      await Template.on(adapter)
        .annotate((t) => ({ draftBody: t.draftVersion.body }))
        .all(),
    );
    expect(annotated.map((t) => t.draftBody)).toEqual(["long b", "long d", null, null]);
    expect(await Company.on(adapter).order((c) => c.id).pluck((c) => c.primaryBranch.city)).toEqual([
      "Bergen",
      "Lima",
      null,
    ]);
  });

  test("some() and none() with no filter ask whether a candidate row exists", async () => {
    expect(byId(await Template.on(adapter).where((t) => t.draftVersion.some()).all()).map((t) => t.id)).toEqual([1, 2]);
    expect(byId(await Template.on(adapter).where((t) => t.draftVersion.none()).all()).map((t) => t.id)).toEqual([3, 4]);
    // the target's conditions ride the ordinary semi-join
    expect(json(adapter.lastSelect().conditions)).toEqual([
      {
        not: {
          operand: { column: "id" },
          op: "in",
          subquery: {
            model: "Version",
            table: "versions",
            select: "template_id",
            conditions: [{ and: [{ operand: { column: "saved_at" }, op: "isNull", value: null }] }],
          },
        },
      },
    ]);
  });

  test("some(filter) asks whether the PICKED row passes the filter", async () => {
    // template 1's picked draft is version 4 (rank 5); version 2 (rank NULL)
    // is a draft too but is not picked
    const high = await Template.on(adapter)
      .where((t) => t.draftVersion.some((v) => v.rank.gte(5)))
      .all();
    expect(high.map((t) => t.id)).toEqual([1]);
    expect(json(adapter.lastSelect().conditions)).toEqual([
      {
        exists: {
          model: "Version",
          table: "versions",
          conditions: [
            {
              operand: {
                scalar: {
                  model: "Version",
                  table: "versions",
                  first: {
                    order: [
                      { operand: { column: "created_at" }, direction: "desc" },
                      { operand: { column: "id" }, direction: "asc" },
                    ],
                  },
                  select: { operand: { column: "id" } },
                  conditions: [
                    { operand: { column: "template_id" }, op: "eq", outerColumn: "id", outerTable: "templates" },
                    { and: [{ operand: { column: "saved_at" }, op: "isNull", value: null }] },
                  ],
                },
              },
              op: "eq",
              outerColumn: "id",
              outerTable: "versions",
            },
            { operand: { column: "rank" }, op: "gte", value: 5 },
          ],
        },
      },
    ]);
    // a filter only a non-picked candidate passes selects nothing
    expect(
      (await Template.on(adapter).where((t) => t.draftVersion.some((v) => v.body.eq("short"))).all()).length,
    ).toBe(0);
    // a scope expression as the filter
    expect(
      byId(await Template.on(adapter).where((t) => t.draftVersion.some(Version.scopes.ranked)).all()).map((t) => t.id),
    ).toEqual([1, 2]);
  });

  test("none(filter) and every(filter) follow from it", async () => {
    // none: no picked row, or the picked row fails the filter
    expect(
      byId(await Template.on(adapter).where((t) => t.draftVersion.none((v) => v.rank.gte(5))).all()).map((t) => t.id),
    ).toEqual([2, 3, 4]);
    // every: vacuously true with no picked row
    expect(
      byId(await Template.on(adapter).where((t) => t.draftVersion.every((v) => v.rank.gte(5))).all()).map((t) => t.id),
    ).toEqual([1, 3, 4]);
  });

  test("a correlated filter compares the picked row with the parent", async () => {
    // companies whose primary branch has the company's own id + 9 as its id
    const companies = await Company.on(adapter)
      .where((c) => c.primaryBranch.some((b) => b.companyId.eq(c.id)))
      .all();
    expect(byId(companies).map((c) => c.id)).toEqual([1, 2]);
  });

  test("a path continues from the picked row: an aggregate beneath it", async () => {
    // primary branches: 10 (2 rooms), 20 (1 room); oldest: 11 (0), 21 (3)
    expect(
      byId(await Company.on(adapter).where((c) => c.primaryBranch.rooms.count().gte(2)).all()).map((c) => c.id),
    ).toEqual([1]);
    expect(
      byId(await Company.on(adapter).where((c) => c.oldestBranch.rooms.count().gte(2)).all()).map((c) => c.id),
    ).toEqual([2]);
    expect(
      byId(await Company.on(adapter).where((c) => c.oldestBranch.rooms.sum((r) => r.seats).eq(3)).all()).map((c) => c.id),
    ).toEqual([2]);
    const scalar = (adapter.lastSelect().conditions[0] as { operand: { scalar: Query.Scalar } }).operand.scalar;
    // the rooms level is tied to the picked branch by id; nothing else
    expect(json(scalar.conditions)).toEqual([
      {
        exists: {
          model: "Branch",
          table: "branches",
          conditions: [
            { operand: { column: "id" }, op: "eq", outerColumn: "branch_id", outerTable: "rooms" },
            {
              operand: {
                scalar: {
                  model: "Branch",
                  table: "branches",
                  first: {
                    order: [
                      { operand: { column: "opened" }, direction: "asc" },
                      { operand: { column: "id" }, direction: "asc" },
                    ],
                  },
                  select: { operand: { column: "id" } },
                  conditions: [
                    { operand: { column: "company_id" }, op: "eq", outerColumn: "id", outerTable: "companies" },
                  ],
                },
              },
              op: "eq",
              outerColumn: "id",
              outerTable: "branches",
            },
          ],
        },
      },
    ]);
  });

  test("a path reaches the member through other members", async () => {
    // remark → version → template → that template's picked draft
    const remarks = await Remark.on(adapter)
      .where((r) => r.version.template.draftVersion.body.eq("long b"))
      .all();
    // remarks 1, 2 (version 4) and 3 (version 2) all sit under template 1
    expect(byId(remarks).map((r) => r.id)).toEqual([1, 2, 3]);
  });

  test("a self-referential path is refused like every shadowing chain", () => {
    expect(() => Template.where((t) => t.draftVersion.template.name.eq("x"))).toThrow(/shadowed/);
  });

  test("a write through a relation target fills its plain-value conditions, as Model.where({...}).create does", async () => {
    // cover = Sheet.where({ kind: "cover" }).where((s) => s.title.like("%"))
    const template = (await Template.on(adapter).where({ id: 2 }).first())!;
    const viaHandle = await template.cover.create({ title: "Front" });
    expect([viaHandle.kind, viaHandle.templateId, viaHandle.title]).toEqual(["cover", 2, "Front"]);
    // the same fill a relation gives
    const viaRelation = await Sheet.on(adapter).where({ kind: "cover" }).create({ title: "Other", templateId: 3 });
    expect(viaRelation.kind).toBe("cover");
    // a nested slot fills too, on create and on update
    const created = await Template.on(adapter).create({ name: "New", cover: { title: "Nested" } });
    expect([created.cover.kind, created.cover.templateId]).toEqual(["cover", created.id]);
    const bare = (await Template.on(adapter).where({ id: 4 }).first())!;
    const updated = await bare.update({ cover: { title: "Late" } });
    expect(updated.cover.kind).toBe("cover");
    // an explicit value wins; a condition that is not a plain value (like) fills nothing
    const explicit = await (await Template.on(adapter).where({ id: 1 }).first())!.cover.create({ title: "P", kind: "page" as never });
    expect(explicit.kind).toBe("page");
    expect(viaHandle.title).toBe("Front");
  });

  test("a scoped include's filter is seen by the gates and rewritten by the plugins, like conditions", async () => {
    // a scope with a correlated exists: without the capability the scoped
    // include of a first-row member is refused before any round trip
    const scoped = () =>
      Model.scoped(Model.or(Version.scopes.drafts, Version.scopes.ranked), {});
    const noExists = fake({ capabilities: { correlatedSubqueries: false } });
    await Template.on(noExists).includes({ lowestRanked: scoped() }).all();
    const withExists = Company.on(fake({ capabilities: { correlatedSubqueries: false } }));
    await expect(
      withExists.includes({ oldestBranch: Model.scoped(Branch.scopes.withRooms, {}) } as never).all(),
    ).rejects.toThrow(/correlatedSubqueries/);
    // lower-uncorrelated-subqueries lowers a subquery inside the filter
    const lowered = fake({ plugins: [lowerIncludes(), lowerUncorrelatedSubqueries()] });
    const companies = byId(
      await Company.on(lowered).includes({ oldestBranch: Model.scoped(Branch.scopes.roomy, {}) } as never).all(),
    );
    // oldest branches: 11 (no rooms), 21 (3 rooms)
    expect(companies.map((c: any) => c.oldestBranch.roomy()?.id)).toEqual([undefined, 21, undefined]);
    const child = lowered.selects().find((s) => s.first !== undefined)!;
    expect(JSON.stringify(child.first!.filter)).not.toContain("subquery");
    // and the same rows with the subquery run inline
    const inline = byId(
      await Company.on(adapter).includes({ oldestBranch: Model.scoped(Branch.scopes.roomy, {}) } as never).all(),
    );
    expect(inline.map((c: any) => c.oldestBranch.roomy()?.id)).toEqual([undefined, 21, undefined]);
  });

  test("the code-split form refuses an order set inside a static of the target", async () => {
    class Kennel extends Model.define("PickKennel", "pick_kennels", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            pup = (Association.hasOne as any)(
              { target: () => Promise.resolve(Pup), relation: (model: typeof Pup) => model.youngest() },
              { inverse: (p: any) => p.kennel },
            ) as Association.HasOne<typeof Pup, "kennel", false, true>;
          },
      )
      .base() {}
    class Pup extends Model.define("PickPup", "pick_pups", { id: Column.Int32, kennelId: Column.Int32, age: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            kennel = Association.belongsTo(Kennel);
          },
      )
      .base() {
      static youngest() {
        return this.order((p) => p.age);
      }
    }
    const kennels = new FakeAdapter({ pick_kennels: [{ id: 1 }], pick_pups: [] }, { models: [Kennel, Pup] });
    await expect(Kennel.on(kennels).includes({ pup: {} }).all()).rejects.toThrow(
      /"pup" on PickKennel: the hasOne target sets its order where the declaration cannot see it/,
    );
  });

  test("one order field on the include node: a first-row hasOne is gated by firstRowPerGroup, not by orderedIncludes", async () => {
    // a first-row hasOne needs firstRowPerGroup and not orderedIncludes
    const noOrdered = fake({ capabilities: { orderedIncludes: false } });
    expect((await Template.on(noOrdered).where({ id: 1 }).includes({ draftVersion: {} }).first())!.draftVersion?.id).toBe(4);
    const noGroups = fake({ capabilities: { firstRowPerGroup: false } });
    await expect(Template.on(noGroups).includes({ draftVersion: {} }).all()).rejects.toThrow(/firstRowPerGroup/);
    // a hand-built node: `order` and `first` on a hasOne
    const node: Query.IncludeNode = {
      key: "draftVersion",
      kind: "hasOne",
      model: "Version",
      table: "versions",
      foreignKey: "template_id",
      scope: null,
      conditions: [],
      children: [],
      order: [{ operand: { column: "id" }, direction: "desc" }],
      first: {},
    };
    const select: Query.Select = { type: "select", model: "Template", table: "templates", conditions: [], order: [], includes: [node] };
    const rows = await Statements.select(fake(), select);
    expect(rows.map((row) => (row["draftVersion"] as { id: number } | null)?.id ?? null)).toEqual([4, 6, null, 7]);
    // the reference plan hands the node's order to the child statement's `first`
    const lowered = fake({ plugins: [lowerIncludes()] });
    await Statements.select(lowered, select);
    expect(json(lowered.selects()[1]!.first)).toEqual({
      per: "template_id",
      order: [{ operand: { column: "id" }, direction: "desc" }],
    });
    expect(lowered.selects()[1]!.order).toEqual([]);
    // the pairings with no one meaning are refused by name, before any round trip
    const refused = async (malformed: object) => {
      const on = fake({ plugins: [lowerIncludes()] });
      await expect(Statements.select(on, { ...select, includes: [malformed as Query.IncludeNode] })).rejects.toThrow(
        /Include node "draftVersion"/,
      );
      expect(on.calls.length).toBe(0);
    };
    const { order, first, ...bare } = node as Extract<Query.IncludeNode, { readonly first?: unknown }>;
    await refused({ ...bare, first }); // first, no order
    await refused({ ...bare, first, order: [] }); // first, an empty order
    await refused({ ...bare, order }); // a hasOne's order, no first
    await refused({ ...bare, kind: "hasMany", order, first }); // first on a hasMany
    await refused({ ...bare, kind: "belongsTo", order }); // an order on a belongsTo
    // an order alone on a hasMany is its array's order, gated by orderedIncludes
    const many = { ...bare, kind: "hasMany", order } as Query.IncludeNode;
    const arrays = await Statements.select(fake(), { ...select, includes: [many] });
    expect((arrays[0]!["draftVersion"] as { id: number }[]).map((row) => row.id)).toEqual([4, 2, 1]);
    await expect(
      Statements.select(fake({ capabilities: { orderedIncludes: false } }), { ...select, includes: [many] }),
    ).rejects.toThrow(/orderedIncludes/);
  });

  test("each form gates on its own capability, before any round trip", async () => {
    const noSubqueries = fake({ capabilities: { firstRowSubqueries: false } });
    await expect(Template.on(noSubqueries).where((t) => t.draftVersion.body.eq("x")).all()).rejects.toThrow(/firstRowSubqueries/);
    await expect(
      Template.on(noSubqueries).where((t) => t.draftVersion.some((v) => v.rank.gte(1))).all(),
    ).rejects.toThrow(/firstRowSubqueries/);
    expect(noSubqueries.calls.length).toBe(0);
    // the preload is the other form and still runs
    expect((await Template.on(noSubqueries).where({ id: 1 }).includes({ draftVersion: {} }).first())!.draftVersion?.id).toBe(4);

    const noGroups = fake({ capabilities: { firstRowPerGroup: false } });
    await expect(Template.on(noGroups).includes({ draftVersion: {} }).all()).rejects.toThrow(/firstRowPerGroup/);
    await expect(
      Company.on(noGroups).includes({ branches: { company: { primaryBranch: {} } } }).all(),
    ).rejects.toThrow(/firstRowPerGroup/);
    expect(noGroups.calls.length).toBe(0);
    expect((await Template.on(noGroups).where((t) => t.draftVersion.body.eq("long b")).all()).length).toBe(1);

    // the lazy load is an ordinary ordered select and needs neither flag
    const neither = fake({ capabilities: { firstRowSubqueries: false, firstRowPerGroup: false } });
    const template = (await Template.on(neither).where({ id: 1 }).first())!;
    expect((await template.draftVersion)?.id).toBe(4);
    // a model-class hasOne and an unordered relation are not first rows
    await Template.on(neither).includes({ plain: {}, savedVersion: {} }).all();
  });
});

/** The filter of a first row (what a scope on the include of such a member
 * becomes) is a second list of conditions. It sits in two places: on the
 * include node, and on the child statement the include plan sends. */
describe.each([
  {
    name: "on the include node",
    statement: (filter: readonly Query.Condition[]): Query.Select => ({
      type: "select",
      model: "Company",
      table: "companies",
      conditions: [],
      order: [],
      includes: [
        {
          key: "oldestBranch",
          kind: "hasOne",
          model: "Branch",
          table: "branches",
          foreignKey: "company_id",
          scope: null,
          conditions: [],
          children: [],
          order: [{ operand: { column: "opened" }, direction: "asc" }],
          first: { filter },
        },
      ],
    }),
    filterOf: (query: Query.Select) => (query.includes[0] as Query.IncludeBranch).first!.filter!,
    ids: (rows: readonly any[]) => rows.flatMap((row) => (row.oldestBranch === null ? [] : [row.oldestBranch.id])),
  },
  {
    name: "on the child statement",
    statement: (filter: readonly Query.Condition[]): Query.Select => ({
      type: "select",
      model: "Branch",
      table: "branches",
      conditions: [],
      order: [],
      includes: [],
      first: { per: "company_id", order: [{ operand: { column: "opened" }, direction: "asc" }], filter },
    }),
    filterOf: (query: Query.Select) => query.first!.filter!,
    ids: (rows: readonly any[]) => rows.map((row) => row.id),
  },
])("the filter of a first row, $name", ({ statement, filterOf, ids }) => {
  // each filter below keeps branch 21 (Cusco, opened 1999, three rooms)
  // and rejects company 1's oldest branch
  const inCusco: Query.Condition = { operand: { column: "city" }, op: "eq", value: "Cusco" };
  const arm = { scope: { name: "inCity", args: ["Cusco"] }, model: "Branch" } as Query.Condition;
  const composite: Query.Condition = {
    composite: [{ column: "opened" }, { column: "id" }],
    op: "lt",
    value: [2000, 0],
  };
  const manyRooms: Query.Condition = {
    operand: {
      scalar: {
        model: "Room",
        table: "rooms",
        select: { agg: "count", kind: "int64" },
        conditions: [
          { operand: { column: "branch_id" }, op: "eq", outerColumn: "id", outerTable: "branches" },
        ],
      },
    },
    op: "gt",
    value: 2,
  };
  const withRooms: Query.Condition = {
    operand: { column: "id" },
    op: "in",
    subquery: {
      model: "Room",
      table: "rooms",
      select: "branch_id",
      conditions: [{ operand: { column: "seats" }, op: "eq", value: 1 }],
    },
  };

  test.each([
    ["flatten-scopes", { and: [inCusco] }, () => flattenScopes(), [inCusco]],
    [
      "lower-scopes",
      arm,
      () => lowerScopes({ models: pickModels }),
      [{ and: [inCusco] }],
    ],
    [
      "lower-uncorrelated-subqueries",
      withRooms,
      () => lowerUncorrelatedSubqueries(),
      [{ operand: { column: "id" }, op: "in", value: [21] }],
    ],
  ] as const)("%s rewrites it", async (_name, condition, plugin, rewritten) => {
    const adapter = fake({ plugins: [plugin()] });
    expect(ids(await Statements.select(adapter, statement([condition])))).toEqual([21]);
    expect(json(filterOf(adapter.lastSelect()))).toEqual(rewritten);
  });

  test("lower-composite-comparisons rewrites it, and without the plugin the gate refuses it", async () => {
    const capabilities = { compositeComparisons: false };
    const adapter = fake({ capabilities, plugins: [lowerCompositeComparisons()] });
    expect(ids(await Statements.select(adapter, statement([composite])))).toEqual([21]);
    expect(JSON.stringify(filterOf(adapter.lastSelect()))).not.toContain("composite");
    const bare = fake({ capabilities });
    await expect(Statements.select(bare, statement([composite]))).rejects.toThrow(/compositeComparisons/);
    expect(bare.calls).toEqual([]);
  });

  test("forward-scopes sends the scope's name", async () => {
    // the statement as it leaves this edge; a backend resolves the name
    const sent: Query.Select[] = [];
    const backend = fake({ plugins: [lowerScopes({ models: pickModels })] });
    class Client extends FakeAdapter {
      override async select(query: Query.Select) {
        sent.push(query);
        return (await Statements.select(backend, json(query))) as { [column: string]: unknown }[];
      }
    }
    const client = new Client({}, { models: pickModels, plugins: [forwardScopes()] });
    const annexed = {
      and: [inCusco],
      [Query.scope]: { name: "inCity", args: ["Cusco"], model: "Branch" },
    } as unknown as Query.Condition;
    expect(ids(await Statements.select(client, statement([annexed])))).toEqual([21]);
    expect(filterOf(sent[0]!)).toEqual([arm]);
  });

  test("lower-scalar-aggregates refuses a scalar in it, and without the plugin the gate does", async () => {
    expect(ids(await Statements.select(fake(), statement([manyRooms])))).toEqual([21]);
    const capabilities = { scalarSubqueries: false };
    const cured = fake({ capabilities, plugins: [lowerScalarAggregates()] });
    await expect(Statements.select(cured, statement([manyRooms]))).rejects.toThrow(
      /lower-scalar-aggregates: an include node carries an association scalar/,
    );
    const bare = fake({ capabilities });
    await expect(Statements.select(bare, statement([manyRooms]))).rejects.toThrow(/scalarSubqueries/);
    expect([...cured.calls, ...bare.calls]).toEqual([]);
  });

  test("a native predicate in it is gated", async () => {
    const native = (Condition.native as any)("branches", (eb: any) => eb("opened", "<", 2000)) as Query.Condition;
    const adapter = fake();
    await expect(Statements.select(adapter, statement([native]))).rejects.toThrow(/nativeConditions/);
    expect(adapter.calls).toEqual([]);
  });
});

test("a count over first rows: its filter is lowered, or refused, like a select's", async () => {
  const counted = (filter: Query.Condition): Query.Select => ({
    type: "select",
    model: "Branch",
    table: "branches",
    conditions: [],
    order: [],
    includes: [],
    first: { per: "company_id", order: [{ operand: { column: "opened" }, direction: "asc" }], filter: [filter] },
  });
  const lowered = fake({ plugins: [lowerUncorrelatedSubqueries()] });
  const subquery: Query.Condition = {
    operand: { column: "id" },
    op: "in",
    subquery: { model: "Room", table: "rooms", select: "branch_id", conditions: [{ operand: { column: "seats" }, op: "eq", value: 1 }] },
  };
  // of the two oldest branches only 21 has a room with one seat
  expect(await Statements.count(lowered, counted(subquery))).toBe(1);
  const sent = lowered.calls.find((call) => call.method === "count")!.query as Query.Select;
  expect(JSON.stringify(sent.first)).not.toContain("subquery");
  const cured = fake({ capabilities: { scalarSubqueries: false }, plugins: [lowerScalarAggregates()] });
  const scalar: Query.Condition = {
    operand: {
      scalar: {
        model: "Room",
        table: "rooms",
        select: { agg: "count", kind: "int64" },
        conditions: [{ operand: { column: "branch_id" }, op: "eq", outerColumn: "id", outerTable: "branches" }],
      },
    },
    op: "gt",
    value: 2,
  };
  await expect(Statements.count(cured, counted(scalar))).rejects.toThrow(/lower-scalar-aggregates: an include node/);
  expect(cured.calls).toEqual([]);
});

describe("what the member does not offer", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = fake();
  });

  test("create on the handle", async () => {
    const template = (await Template.on(adapter).where({ id: 1 }).first())!;
    expect(() => (template.draftVersion as any).create({ body: "x" })).toThrow(
      /"draftVersion" on Template is the first row of an ordered relation: it takes no create/,
    );
  });

  test("a nested write slot", async () => {
    await expect(
      (Template.on(adapter) as any).create({ name: "New", draftVersion: { body: "x", createdAt: Temporal.Now.instant() } }),
    ).rejects.toThrow(/"draftVersion" on Template is the first row of an ordered relation: it is not a payload slot/);
  });

  test("the native anchor", async () => {
    const template = (await Template.on(adapter).where({ id: 1 }).first())!;
    expect(() => (template.draftVersion as any).query).toThrow(/no native \.query anchor|no native query surface/);
  });
});

describe("the code-split form", () => {
  test("the transform's { target, relation } wrapper resolves to the same member", async () => {
    let imports = 0;
    class Den extends Model.define("PickDen", "pick_dens", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            cub = (Association.hasOne as any)(
              {
                target: () => {
                  imports += 1;
                  return Promise.resolve(Cub);
                },
                relation: (model: typeof Cub) => model.order((c) => c.age, "desc"),
              },
              { inverse: (c: any) => c.den },
            ) as Association.HasOne<typeof Cub, "den", false, true>;
          },
      )
      .base() {}
    class Cub extends Model.define("PickCub", "pick_cubs", {
      id: Column.Int32,
      denId: Column.Int32.pipe(Column.foreignKey(() => Den)),
      age: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            den = Association.belongsTo(Den);
          },
      )
      .base() {}
    const dens = new FakeAdapter(
      {
        pick_dens: [{ id: 1 }],
        pick_cubs: [
          { id: 1, den_id: 1, age: 2 },
          { id: 2, den_id: 1, age: 7 },
        ],
      },
      { models: [Den, Cub] },
    );
    // known to be a query target before the import settles
    const association = Reflect_.of(Den).associations.get("cub")!;
    expect(association.kind === "hasOne" && association.first).toBe(true);
    expect(imports).toBe(0);
    expect(() => Den.where((d) => d.cub.age.eq(7))).toThrow(/code-split target has not resolved yet/);
    const loaded = (await Den.on(dens).includes({ cub: {} }).first())!;
    expect(loaded.cub?.id).toBe(2);
    expect(imports).toBe(1);
    const lazy = (await Den.on(dens).first())!;
    expect((await lazy.cub)?.id).toBe(2);
    expect((await Den.on(dens).where((d) => d.cub.age.eq(7)).all()).length).toBe(1);
    expect(imports).toBe(1);
  });
});

describe("when the target is built", () => {
  test("a target that reads an association of its own model, or of the declaring model, reflects", async () => {
    class Person extends Model.define("PickPerson", "pick_people", { id: Column.Int32, active: Column.Boolean })
      .associations(
        (Base) =>
          class extends Base {
            posts = Association.hasMany(Post, { inverse: (p) => p.author });
          },
      )
      .base() {}
    class Post extends Model.define("PickPost", "pick_posts", {
      id: Column.Int32,
      authorId: Column.Int32,
      parentId: Column.Nullable(Column.Int32),
    })
      .associations(
        (Base) =>
          class extends Base {
            author = Association.belongsTo(Person);
            parent = Association.belongsTo(Post);
            // reads `author`, a member of the model being declared
            latestActiveReply = Association.hasOne(
              Post.where((p) => p.author.active.eq(true)).order((p) => p.id, "desc"),
              { inverse: (p) => p.parent },
            );
          },
      )
      .base() {}
    const posts = new FakeAdapter(
      {
        pick_people: [
          { id: 1, active: true },
          { id: 2, active: false },
        ],
        pick_posts: [
          { id: 1, author_id: 1, parent_id: null },
          { id: 2, author_id: 1, parent_id: 1 },
          { id: 3, author_id: 2, parent_id: 1 },
        ],
      },
      { models: [Person, Post] },
    );
    expect([...Reflect_.of(Post).associations.keys()]).toEqual(["author", "parent", "latestActiveReply"]);
    const root = (await Post.on(posts).where({ id: 1 }).includes({ latestActiveReply: {} }).first())!;
    // reply 3 is newer but its author is inactive
    expect(root.latestActiveReply?.id).toBe(2);
    expect((await (await Post.on(posts).where({ id: 1 }).first())!.latestActiveReply)?.id).toBe(2);
  });

  test("a target that reads through a code-split member is built at the member's first use", async () => {
    class Room extends Model.define("PickSplitRoom", "pick_split_rooms", { id: Column.Int32, name: Column.String }).base() {}
    class Desk extends Model.define("PickSplitDesk", "pick_split_desks", { id: Column.Int32 }).base() {}
    const build = (target: (thing: any) => unknown) => {
      class Thing extends Model.define("PickSplitThing", "pick_split_things", {
        id: Column.Int32,
        holderId: Column.Int32,
        roomId: Column.Int32,
        ...Column.PolymorphicRef.columns({ placeType: "type", placeId: "id" }, () => [Room, Desk]),
      })
        .associations(
          (Base) =>
            class extends Base {
              holder = Association.belongsTo(Holder);
              place = Association.belongsTo.polymorphic([codeSplit(Room), codeSplit(Desk)]);
              room = Association.belongsTo(codeSplit(Room));
            },
        )
        .base() {}
      class Holder extends Model.define("PickSplitHolder", "pick_split_holders", { id: Column.Int32 })
        .associations(
          (Base) =>
            class extends Base {
              stored = (Association.hasOne as any)(Thing.where((t) => target(t) as never), {
                inverse: (t: any) => t.holder,
              }) as Association.HasOne<typeof Thing, "holder">;
            },
        )
        .base() {}
      const adapter = new FakeAdapter(
        {
          pick_split_holders: [{ id: 1 }],
          pick_split_things: [{ id: 5, holder_id: 1, room_id: 2, place_type: "PickSplitRoom", place_id: 2 }],
          pick_split_rooms: [{ id: 2, name: "Attic" }],
        },
        { models: [Holder, Thing, Room, Desk] },
      );
      return { Holder, Thing, adapter };
    };
    // each reads a split member of the target in another way
    for (const target of [
      (t: any) => t.place.is(Room).name.eq("Attic"),
      (t: any) => t.place.is(Room).some(),
      (t: any) => t.room.name.eq("Attic"),
      (t: any) => t.room.some(),
    ]) {
      const { Holder, Thing, adapter } = build(target);
      // the model reflects; using the member says what is missing
      expect(() => Reflect_.of(Holder)).not.toThrow();
      expect(() => Holder.where((h: any) => h.stored.some())).toThrow(/resolved yet/);
      // a query that does not touch the member runs
      expect((await Holder.on(adapter).all()).map((holder) => holder.id)).toEqual([1]);
      // and once the split members settle, so does the member
      await Thing.on(adapter).includes({ place: {}, room: {} }).all();
      const holder = (await Holder.on(adapter).includes({ stored: {} }).first())!;
      expect((holder as any).stored?.id).toBe(5);
    }
  });

  test("a chain of three models, reflected from either end", () => {
    const build = () => {
      class A extends Model.define("PickA", "pick_as", { id: Column.Int32, name: Column.String })
        .associations(
          (Base) =>
            class extends Base {
              things = Association.hasMany(B, { inverse: (b) => b.a });
              // reads back through B into A's own members
              busiest = Association.hasOne(
                B.where((b) => Model.and(b.cs.none(), b.a.name.eq("x"))).order((b) => b.id),
                { inverse: (b) => b.a },
              );
            },
        )
        .base() {}
      class B extends Model.define("PickB", "pick_bs", { id: Column.Int32, aId: Column.Int32 })
        .associations(
          (Base) =>
            class extends Base {
              a = Association.belongsTo(A);
              cs = Association.hasMany(C, { inverse: (c) => c.b });
            },
        )
        .base() {}
      class C extends Model.define("PickC", "pick_cs", { id: Column.Int32, bId: Column.Int32 })
        .associations(
          (Base) =>
            class extends Base {
              b = Association.belongsTo(B);
            },
        )
        .base() {}
      return { A, B, C };
    };
    const forward = build();
    expect([...Reflect_.of(forward.A).associations.keys()]).toEqual(["things", "busiest"]);
    expect([...Reflect_.of(forward.B).associations.keys()]).toEqual(["a", "cs"]);
    const backward = build();
    expect([...Reflect_.of(backward.B).associations.keys()]).toEqual(["a", "cs"]);
    expect([...Reflect_.of(backward.A).associations.keys()]).toEqual(["things", "busiest"]);
    for (const { A } of [forward, backward])
      expect(Reflect_.relationTarget(A, "busiest", Reflect_.of(A).associations.get("busiest")!)!.conditions.length).toBe(1);
  });

  test("a scope in the target is evaluated at each use, like the scope called on a relation", async () => {
    let floor = 10;
    class Shop extends Model.define("PickShop", "pick_shops", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            next = Association.hasOne(Slot.upcoming().order((s) => s.at), { inverse: (s) => s.shop });
          },
      )
      .base() {}
    class Slot extends Model.define("PickSlot", "pick_slots", {
      id: Column.Int32,
      shopId: Column.Int32.pipe(Column.foreignKey(() => Shop)),
      at: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            shop = Association.belongsTo(Shop);
          },
      )
      // stands for `at > now()`
      .scope({ upcoming: (q) => q.where((s) => s.at.gt(floor)) })
      .base() {}
    const shops = new FakeAdapter(
      {
        pick_shops: [{ id: 1 }],
        pick_slots: [
          { id: 1, shop_id: 1, at: 20 },
          { id: 2, shop_id: 1, at: 40 },
        ],
      },
      { models: [Shop, Slot] },
    );
    const next = async () => ({
      included: (await Shop.on(shops).includes({ next: {} }).first())!.next?.id,
      lazy: (await (await Shop.on(shops).first())!.next)?.id,
      filtered: (await Shop.on(shops).where((s) => s.next.at.gte(0)).pluck((s) => s.next.id))[0],
      direct: (await Slot.on(shops).upcoming().order((s) => s.at).first())?.id,
    });
    expect(await next()).toEqual({ included: 1, lazy: 1, filtered: 1, direct: 1 });
    floor = 30;
    expect(await next()).toEqual({ included: 2, lazy: 2, filtered: 2, direct: 2 });
  });

  test("a trait's field that builds a relation is real on records, also beneath a later association step", async () => {
    class Stamped extends Model.trait().base() {
      others = Branch.where({ city: "Oslo" });
    }
    // a trait with an association step of its own, applied AFTER Stamped:
    // its step's construction reaches Stamped's fields
    class Kidded extends Model.trait()
      .associations(
        (Base) =>
          class extends Base {
            kids = Association.hasMany(Kid, { inverse: (k) => k.host });
          },
      )
      .base() {}
    class Host extends Model.define("PickHost", "pick_hosts", { id: Column.Int32 })
      .with(Stamped)
      .with(Kidded)
      .base() {}
    class Kid extends Model.define("PickKid", "pick_kids", { id: Column.Int32, hostId: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            host = Association.belongsTo(Host);
          },
      )
      .base() {}
    const adapter = new FakeAdapter({ pick_hosts: [{ id: 1 }], pick_kids: [] }, { models: [Host, Kid] });
    const record = (await Host.on(adapter).first())!;
    expect(stateOf(record.others)?.conditions).toEqual([{ operand: { column: "city" }, op: "eq", value: "Oslo" }]);
  });

  test("a throwing initializer leaves the window closed", () => {
    let fail = true;
    class Fragile extends Model.define("PickFragile", "pick_fragiles", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            branches = (() => {
              if (fail) throw new Error("initializer failed");
              return Association.hasMany(Branch, { inverse: (b) => b.company as never });
            })();
          },
      )
      .base() {}
    expect(() => Reflect_.of(Fragile)).toThrow(/initializer failed/);
    // outside any construction the statics build real relations again
    expect(stateOf(Branch.order((b) => b.id))?.order.length).toBe(1);
    expect(Reflect_.inStep()).toBe(false);
    fail = false;
    expect(() => new Fragile()).not.toThrow();
    expect(Reflect_.inStep()).toBe(false);
  });
});

describe("the matcher", () => {
  test("sorted orders like ORDER BY: entries in priority, direction, NULL placement, stable ties", () => {
    const rows = [
      { id: 1, n: 2, s: "b" },
      { id: 2, n: null, s: "a" },
      { id: 3, n: 2, s: "a" },
      { id: 4, n: 1, s: "z" },
    ];
    const order = (entries: readonly Query.OrderEntry[]) =>
      Matcher.create()
        .sorted(rows, entries)
        .map((row) => row.id);
    expect(order([{ operand: { column: "n" }, direction: "asc", nulls: "last" }])).toEqual([4, 1, 3, 2]);
    expect(order([{ operand: { column: "n" }, direction: "desc", nulls: "last" }])).toEqual([1, 3, 4, 2]);
    expect(order([{ operand: { column: "n" }, direction: "asc", nulls: "first" }])).toEqual([2, 4, 1, 3]);
    expect(order([{ operand: { column: "n" }, direction: "desc", nulls: "first" }])).toEqual([2, 1, 3, 4]);
    // an entry that names no placement takes Postgres' default
    expect(order([{ operand: { column: "n" }, direction: "asc" }])).toEqual([4, 1, 3, 2]);
    expect(order([{ operand: { column: "n" }, direction: "desc" }])).toEqual([2, 1, 3, 4]);
    expect(
      order([
        { operand: { column: "n" }, direction: "desc", nulls: "last" },
        { operand: { column: "s" }, direction: "asc", nulls: "last" },
      ]),
    ).toEqual([3, 1, 4, 2]);
    expect(order([])).toEqual([1, 2, 3, 4]);
  });

  test("a scalar with pick reads its first row; without pick two rows stay a loud error", () => {
    const seed = pickSeed();
    const matcher = Matcher.create({ tables: (table) => seed[table] ?? [] });
    const scalar: Query.Scalar = {
      model: "Branch",
      table: "branches",
      select: { operand: { column: "city" } },
      conditions: [{ operand: { column: "company_id" }, op: "eq", outerColumn: "id", outerTable: "companies" }],
    };
    expect(() => matcher.scalar(scalar, { id: 1 }, "companies")).toThrow(/returned 3 rows/);
    const picked: Query.Scalar = {
      ...scalar,
      first: {
        order: [
          { operand: { column: "opened" }, direction: "desc" },
          { operand: { column: "id" }, direction: "asc" },
        ],
      },
    };
    expect(matcher.scalar(picked, { id: 1 }, "companies")).toBe("Bergen");
    expect(matcher.scalar(picked, { id: 3 }, "companies")).toBeNull();
    // a first row is supported whatever its order reads: text compares by
    // the adapter's collation, or by code point with none (text-ordering.md)
    const typed = Matcher.create({
      tables: (table) => seed[table] ?? [],
      columns: (table) => (table === "branches" ? Reflect_.of(Branch).columnsByName : undefined),
    });
    const condition = (scalar: Query.Scalar): Query.Condition => ({ operand: { scalar }, op: "eq", value: "x" });
    expect(typed.supports([condition(picked)])).toBe(true);
    expect(matcher.supports([condition(picked)])).toBe(true); // kinds unknown
    const byCity: Query.Scalar = {
      ...scalar,
      first: { order: [{ operand: { column: "city" }, direction: "asc", nulls: "last" }] },
    };
    expect(typed.supports([condition(byCity)])).toBe(true);
    expect(typed.scalar(byCity, { id: 1 }, "companies")).toBe("Bergen");
  });
});
