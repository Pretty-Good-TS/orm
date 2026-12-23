import type Adapter from "../../src/query/Adapter.js";
import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import { Bookable, BookableTemplate, ClassTagLink, Enrollment, Service, Studio } from "./narrowing.js";

// The include half of docs/partially-implemented/polymorphic-narrowing.md: the merge
// tests Patrick required on 2026-12-21, each through every door that
// merges include trees, and the single-entry cases. Run in memory
// (tests/runtime) and on PGlite (tests/integration) against one expected
// value.

// ------------------------------ observation ---------------------------------

/** What a synchronous read of a member gives, as text: "unloaded" for a
 * lazy handle, "none" for a loaded member with no record, else the record
 * with every loaded child, `Yoga(classTagLinks: [1, 2])`. */
export const seen = (value: any): string => {
  if (value === undefined || value === null) return "none";
  if (typeof value.then === "function") return "unloaded";
  return summary(value.toJSON());
};

const summary = (json: any): string => {
  if (json === null) return "none";
  if (Array.isArray(json))
    return `[${[...json]
      .sort((a, b) => a.id - b.id)
      .map(summary)
      .join(", ")}]`;
  const children = Object.keys(json)
    .filter((key) => typeof json[key] === "object" && json[key] !== null)
    .sort()
    .map((key) => `${key}: ${summary(json[key])}`);
  return `${json.name ?? json.title ?? json.id}${children.length === 0 ? "" : `(${children.join(", ")})`}`;
};

/** One bookable's template member, read every way that runs no statement. */
const reads = (row: any) => {
  const member = row.template;
  if (member === undefined) return "none";
  const service = member.is(Service);
  // a Service entry with a scope is read through the scope's name
  const scoped = (name: "active" | "streamed") => (service === undefined ? "none" : seen(service[name]()));
  return {
    member: seen(member),
    template: seen(member.is(BookableTemplate)),
    service: seen(service),
    active: scoped("active"),
    streamed: scoped("streamed"),
  };
};

/** The rows the merge tests read: a class on each template kind, a class
 * with no template, and one whose template row is gone. */
const ids = [1, 3, 4, 5, 6];
export const observe = (rows: readonly any[]): { [id: number]: unknown } =>
  Object.fromEntries(rows.map((row) => [row.id, reads(row)]));

// --------------------------------- doors ------------------------------------

type Door = { readonly name: string; readonly load: (adapter: Adapter, parts: readonly any[]) => Promise<any[]> };

const base = (adapter: Adapter): any => Bookable.on(adapter).where({ id: ids }).order((r: any) => r.id);
const tree = (part: any): any => ({ template: part });

/** Every way two include trees become one. The parts are typed `any`: the
 * types of each merge are tests/types/polymorphic-narrowing.test-d.ts. */
export const mergeDoors: readonly Door[] = [
  { name: "an array of entries", load: async (adapter, parts) => await base(adapter).includes(tree(parts)).all() },
  {
    name: "a list of trees",
    load: async (adapter, parts) => await base(adapter).includes(parts.map(tree)).all(),
  },
  {
    name: "chained includes",
    load: async (adapter, parts) =>
      await parts.reduce((relation, part) => relation.includes(tree(part)), base(adapter)).all(),
  },
  {
    name: "Preload.spec",
    load: async (adapter, parts) =>
      await base(adapter)
        .includes((Preload.spec as any)(Bookable, ...parts.map(tree)))
        .all(),
  },
  {
    name: "a Preload.fn folded into another's spec",
    load: async (adapter, parts) => {
      const [outer, ...inner] = parts;
      const composed = inner.reduce(
        (fn: any, part) =>
          Preload.fn((Preload.spec as any)(Bookable, fn.preloadSpec, tree(part)), () => undefined),
        Preload.fn((Preload.spec as any)(Bookable, tree(outer)), () => undefined),
      );
      return await base(adapter).includes(composed.preloadSpec).all();
    },
  },
  {
    name: "record.include",
    load: async (adapter, parts) => {
      const [first, ...rest] = parts;
      const rows: any[] = await base(adapter).includes(tree(first)).all();
      const out: any[] = [];
      for (const row of rows) {
        let next = row;
        for (const part of rest) next = await next.include(tree(part));
        out.push(next);
      }
      return out;
    },
  },
  {
    name: "Model.include over a list",
    load: async (adapter, parts) => {
      const [first, ...rest] = parts;
      let rows: any = await base(adapter).includes(tree(first)).all();
      for (const part of rest) rows = await Bookable.include(rows, tree(part));
      return rows;
    },
  },
];

// --------------------------------- merges -----------------------------------

type Expected = { readonly [id: number]: unknown };
type Merge = { readonly name: string; readonly parts: () => readonly any[]; readonly expected: Expected };

const links = () => Preload.is(BookableTemplate, { classTagLinks: {} });
/** A row's five reads when no entry is scoped: the member is loaded, and
 * so is each target of it. A Service scope then filters in memory. */
const onTemplate = (text: string) => ({ member: text, template: text, service: "none", active: "none", streamed: "none" });
const onService = (text: string, scope: "active" | "streamed") => ({
  member: text,
  template: "none",
  service: text,
  active: scope === "active" ? text : "none",
  streamed: scope === "streamed" ? text : "none",
});
const plain: Expected = {
  1: onTemplate("Yoga"),
  3: onService("Massage", "active"),
  4: onService("Coaching", "streamed"),
  5: "none",
  6: "none",
};
/** The same reads when the Service entry is scoped and serves both
 * scopes: neither the member nor `is(Service)` is loaded without one. */
const unloaded = { member: "unloaded", service: "unloaded" };

export const merges: readonly Merge[] = [
  // 1. an entry merged with no entry, in both orders
  {
    name: "a whole load, then an entry",
    parts: () => [{}, links()],
    expected: { ...plain, 1: onTemplate("Yoga(classTagLinks: [1, 2])") },
  },
  {
    name: "an entry, then a whole load",
    parts: () => [links(), {}],
    expected: { ...plain, 1: onTemplate("Yoga(classTagLinks: [1, 2])") },
  },
  // a whole load asked for every target whole, so it absorbs a scope
  {
    name: "a whole load, then a scoped entry",
    parts: () => [{}, Preload.is(Service, Model.scoped(Service.scopes.active, { teacher: {} }))],
    expected: { ...plain, 3: onService("Massage(teacher: Ada)", "active") },
  },
  {
    name: "a scoped entry, then a whole load",
    parts: () => [Preload.is(Service, Service.scopes.active), {}],
    expected: plain,
  },
  {
    name: "a whole load, an entry, then another target's scoped entry",
    parts: () => [{}, links(), Preload.is(Service, Service.scopes.active)],
    expected: { ...plain, 1: onTemplate("Yoga(classTagLinks: [1, 2])") },
  },
  // 2. two entries for one target
  {
    name: "one target, different children",
    parts: () => [links(), Preload.is(BookableTemplate, { studio: {} })],
    expected: { ...plain, 1: onTemplate("Yoga(classTagLinks: [1, 2], studio: Downtown)") },
  },
  {
    name: "one target, the same child deeper",
    parts: () => [links(), Preload.is(BookableTemplate, { classTagLinks: { classTag: {} } })],
    expected: {
      ...plain,
      1: onTemplate("Yoga(classTagLinks: [1(classTag: beginner), 2(classTag: outdoor)])"),
    },
  },
  // 3. scoped entries for one target
  {
    name: "one target, two different scopes with their own children",
    parts: () => [
      Preload.is(Service, Model.scoped(Service.scopes.active, { teacher: {} })),
      Preload.is(Service, Model.scoped(Service.scopes.streamed, { bookables: {} })),
    ],
    expected: {
      1: { ...unloaded, template: "Yoga", active: "none", streamed: "none" },
      3: {
        ...unloaded,
        template: "none",
        active: "Massage(bookables: [Wed massage], teacher: Ada)",
        streamed: "none",
      },
      4: { ...unloaded, template: "none", active: "none", streamed: "Coaching(bookables: [Thu coaching])" },
      5: { ...unloaded, template: "none", active: "none", streamed: "none" },
      6: { ...unloaded, template: "none", active: "none", streamed: "none" },
    },
  },
  {
    name: "one target, a scope then the whole target",
    parts: () => [
      Preload.is(Service, Service.scopes.active),
      Preload.is(Service, { teacher: {} }),
    ],
    expected: { ...plain, 3: onService("Massage(teacher: Ada)", "active") },
  },
  {
    name: "one target, the whole target then a scope with children",
    parts: () => [
      Preload.is(Service, {}),
      Preload.is(Service, Model.scoped(Service.scopes.active, { teacher: {} })),
    ],
    expected: { ...plain, 3: onService("Massage(teacher: Ada)", "active") },
  },
  // 4. entries for different targets
  {
    name: "two targets, each with its own children",
    parts: () => [links(), Preload.is(Service, { teacher: {} })],
    expected: {
      ...plain,
      1: onTemplate("Yoga(classTagLinks: [1, 2])"),
      3: onService("Massage(teacher: Ada)", "active"),
    },
  },
  {
    name: "two targets, one of them scoped",
    parts: () => [links(), Preload.is(Service, Model.or(Service.scopes.active, Service.scopes.streamed))],
    expected: {
      1: { ...unloaded, template: "Yoga(classTagLinks: [1, 2])", active: "none", streamed: "none" },
      3: { ...unloaded, template: "none", active: "Massage", streamed: "none" },
      4: { ...unloaded, template: "none", active: "none", streamed: "Coaching" },
      5: { ...unloaded, template: "none", active: "none", streamed: "none" },
      6: { ...unloaded, template: "none", active: "none", streamed: "none" },
    },
  },
];

// ------------------------------ other includes ------------------------------

export type IncludeCase = {
  readonly name: string;
  readonly read: (adapter: Adapter) => Promise<unknown>;
  readonly expected: unknown;
};

export const includeCases: readonly IncludeCase[] = [
  {
    name: "an aggregate preload inside an entry",
    read: async (adapter) => {
      const rows = await Bookable.on(adapter)
        .where({ id: [1, 2, 3, 9] })
        .order((r) => r.id)
        .includes({
          template: Preload.is(BookableTemplate, {
            classTagLinks: Preload.aggregate(ClassTagLink, (l) => l.count()),
          }),
        })
        .all();
      return rows.map((row) => row.template?.is(BookableTemplate)?.classTagLinks.count());
    },
    expected: [2, 0, undefined, 1],
  },
  {
    name: "an annotation inside an entry, a scalar included",
    read: async (adapter) => {
      const rows = await Bookable.on(adapter)
        .where({ id: [1, 3, 9] })
        .order((r) => r.id)
        .includes({
          template: Preload.is(
            BookableTemplate,
            Preload.annotate(BookableTemplate, (t) => ({ cents: t.priceCents, links: t.classTagLinks.count() })),
          ),
        })
        .all();
      return rows.map((row) => {
        const template = row.template?.is(BookableTemplate);
        return template && [template.name, template.cents, template.links];
      });
    },
    expected: [["Yoga", 2000, 2], undefined, ["Pilates", 1500, 1]],
  },
  {
    name: "a scope whose condition is an uncorrelated subquery",
    read: async (adapter) => {
      const rows = await Bookable.on(adapter)
        .where({ id: [3, 4] })
        .order((r) => r.id)
        .includes({ template: Preload.is(Service, Service.scopes.taught("Ada")) })
        .all();
      return rows.map((row) => seen(row.template.is(Service).taught("Ada")));
    },
    expected: ["Massage", "none"],
  },
  {
    name: "a polymorphic member below another association, narrowed there",
    read: async (adapter) => {
      const rows = await Enrollment.on(adapter)
        .order((r) => r.id)
        .includes({ bookable: { template: Preload.is(BookableTemplate, { studio: {} }) } })
        .all();
      return rows.map((row) => seen(row.bookable));
    },
    expected: [
      "Mon yoga(template: Yoga(studio: Downtown))",
      "Wed massage(template: Massage)",
      "none",
      "No template",
      "Fri pilates(template: Pilates(studio: Downtown))",
    ],
  },
  {
    name: "a polymorphic member below an entry of another",
    read: async (adapter) => {
      const rows = await Bookable.on(adapter)
        .where({ id: 1 })
        .includes({
          template: Preload.is(BookableTemplate, {
            classTagLinks: { template: Preload.is(BookableTemplate, { studio: {} }) },
          }),
        })
        .all();
      return rows.map((row) => seen(row.template));
    },
    expected: ["Yoga(classTagLinks: [1(template: Yoga(studio: Downtown)), 2(template: Yoga(studio: Downtown))])"],
  },
  {
    name: "what is(Target) loads on a record that included nothing",
    read: async (adapter) => {
      const rows = await Bookable.on(adapter).order((r) => r.id).all();
      const out: unknown[] = [];
      for (const row of rows) {
        const template = await row.template.is(BookableTemplate);
        const service = await row.template.is(Service).active();
        out.push([template?.name, service?.name]);
      }
      return out;
    },
    expected: [
      ["Yoga", undefined],
      ["Boxing", undefined],
      [undefined, "Massage"],
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
      ["Pilates", undefined],
    ],
  },
  {
    name: "arrays of entries on a member below the root merge with a later include",
    read: async (adapter) => {
      const rows = await Enrollment.on(adapter)
        .where({ id: [1, 2] })
        .order((r) => r.id)
        .includes({ bookable: { template: [Preload.is(BookableTemplate, { classTagLinks: {} }), Preload.is(Service, {})] } })
        .includes({ bookable: { template: [Preload.is(BookableTemplate, { studio: {} }), Preload.is(Service, { teacher: {} })] } })
        .all();
      return rows.map((row) => seen(row.bookable?.template));
    },
    expected: ["Yoga(classTagLinks: [1, 2], studio: Downtown)", "Massage(teacher: Ada)"],
  },
  {
    name: "a scoped read of a target loaded whole filters in memory",
    read: async (adapter) => {
      const rows = await Bookable.on(adapter)
        .where({ id: [1, 2] })
        .order((r) => r.id)
        .includes({ template: {} })
        .all();
      return rows.map((row) => seen(row.template?.is(BookableTemplate)?.priced()));
    },
    expected: ["Yoga", "none"],
  },
  {
    name: "Studio, reached only through an entry, is shared by the templates that name it",
    read: async (adapter) => {
      const rows = await Bookable.on(adapter)
        .where({ id: [1, 9] })
        .order((r) => r.id)
        .includes({ template: Preload.is(BookableTemplate, { studio: {} }) })
        .all();
      const [first, second] = rows.map((row) => row.template?.is(BookableTemplate)?.studio);
      return [first === second, Model.is(first, Studio)];
    },
    expected: [true, true],
  },
];
