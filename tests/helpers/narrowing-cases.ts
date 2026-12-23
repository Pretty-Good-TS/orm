import Model from "../../src/Model.js";
import type { WhereBuild } from "../../src/model/Relation.js";
import type Adapter from "../../src/query/Adapter.js";
import { Bookable, BookableTemplate, ClassTag, ClassTagLink, Enrollment, Service } from "./narrowing.js";

// The reads through a narrowed polymorphic member, each with the answer it
// must give. tests/runtime/polymorphic-narrowing.test.ts runs them in
// memory and tests/integration/polymorphic-narrowing.test.ts on PGlite, so
// the two executors are held to one answer, written down once.

export type Case = {
  readonly name: string;
  readonly read: (adapter: Adapter) => PromiseLike<unknown>;
  readonly expected: unknown;
};

const ids = async (relation: { all(): PromiseLike<readonly { readonly id: number }[]> }) =>
  (await relation.all()).map((record) => record.id);

const bookables = (
  name: string,
  where: WhereBuild<Bookable>,
  expected: readonly number[],
): Case => ({
  name,
  read: (adapter) => ids(Bookable.on(adapter).where(where).order((b) => b.id)),
  expected,
});

export const filterCases: readonly Case[] = [
  bookables("some(): the row exists and is the target", (b) => b.template.is(BookableTemplate).some(), [1, 2, 9]),
  bookables("some(): the other target", (b) => b.template.is(Service).some(), [3, 4]),
  bookables("some(builder)", (b) => b.template.is(BookableTemplate).some((t) => t.name.like("%o%")), [1, 2]),
  bookables("some(scope)", (b) => b.template.is(Service).some(Service.scopes.active), [3]),
  bookables(
    "some(scope union)",
    (b) => b.template.is(Service).some(Model.or(Service.scopes.active, Service.scopes.streamed)),
    [3, 4],
  ),
  bookables(
    "some, through the target's own has side",
    (b) => b.template.is(BookableTemplate).some((t) => t.classTagLinks.some((l) => l.classTagId.in([2]))),
    [1],
  ),
  bookables(
    "some, the target has no rows on its has side",
    (b) => b.template.is(BookableTemplate).some((t) => t.classTagLinks.none()),
    [2],
  ),
  bookables(
    "some, referencing a column of the enclosing row",
    (b) => b.template.is(BookableTemplate).some((t) => t.id.eq(b.id)),
    [1, 2],
  ),
  bookables("none(): other targets, null and half references, a missing row", (b) => b.template.is(BookableTemplate).none(), [3, 4, 5, 6, 7, 8]),
  bookables("none(builder)", (b) => b.template.is(BookableTemplate).none((t) => t.name.eq("Yoga")), [2, 3, 4, 5, 6, 7, 8, 9]),
  bookables("none(scope)", (b) => b.template.is(Service).none(Service.scopes.active), [1, 2, 4, 5, 6, 7, 8, 9]),
  bookables(
    "none, referencing a column of the enclosing row",
    (b) => b.template.is(BookableTemplate).none((t) => t.id.eq(b.id)),
    [3, 4, 5, 6, 7, 8, 9],
  ),
  bookables("every(builder): only a target row that fails is out", (b) => b.template.is(BookableTemplate).every((t) => t.name.eq("Yoga")), [1, 3, 4, 5, 6, 7, 8]),
  bookables(
    "every: an UNKNOWN filter cannot witness against the row",
    (b) => b.template.is(BookableTemplate).every((t) => t.priceCents.gt(1800)),
    [1, 2, 3, 4, 5, 6, 7, 8],
  ),
  bookables(
    "a union over both targets",
    (b) =>
      Model.or(
        b.template.is(BookableTemplate).some((t) => t.name.eq("Yoga")),
        b.template.is(Service).some((s) => s.name.eq("Massage")),
      ),
    [1, 3],
  ),
  bookables(
    "not(some) and none agree on whole references, null halves included",
    (b) => Model.and(Model.not(b.template.is(Service).some()), b.template.is(Service).none()),
    [1, 2, 6, 7, 9],
  ),
  {
    name: "nested inside another association's builder",
    read: (adapter) =>
      ids(
        Enrollment.on(adapter)
          .where((e) => e.bookable.some((b) => b.template.is(BookableTemplate).some((t) => t.studioId.eq(1))))
          .order((e) => e.id),
      ),
    expected: [1, 5],
  },
  {
    name: "from the target's side and back",
    read: (adapter) =>
      ids(
        BookableTemplate.on(adapter)
          .where((t) => t.bookables.some((b) => b.template.is(BookableTemplate).some((again) => again.priceCents.gt(1800))))
          .order((t) => t.id),
      ),
    expected: [1],
  },
  {
    name: "over a pair that is not nullable",
    read: (adapter) => ids(ClassTagLink.on(adapter).where((l) => l.template.is(BookableTemplate).none()).order((l) => l.id)),
    expected: [4],
  },
  {
    name: "count and exists",
    read: async (adapter) => {
      const tagged = Bookable.on(adapter).where((b) => b.template.is(BookableTemplate).some((t) => t.classTagLinks.some()));
      return [await tagged.count(), await tagged.exists()];
    },
    expected: [2, true],
  },
  {
    name: "the target's belongsTo inside the filter",
    read: (adapter) =>
      ids(
        Bookable.on(adapter)
          .where((b) => b.template.is(BookableTemplate).some((t) => t.studio.some((s) => s.name.eq("Harbour"))))
          .order((b) => b.id),
      ),
    expected: [2],
  },
];

const ordered = (
  name: string,
  order: (adapter: Adapter) => { all(): PromiseLike<readonly { readonly id: number }[]> },
  expected: readonly number[],
): Case => ({ name, read: (adapter) => ids(order(adapter)), expected });

export const scalarCases: readonly Case[] = [
  // order: rows of another target, with no reference or a missing row sort as NULL
  ordered(
    "order by the target's column",
    (adapter) => Bookable.on(adapter).order((b) => b.template.is(BookableTemplate).name).order((b) => b.id),
    [2, 9, 1, 3, 4, 5, 6, 7, 8],
  ),
  ordered(
    "order, descending",
    (adapter) => Bookable.on(adapter).order((b) => b.template.is(BookableTemplate).name, "desc").order((b) => b.id),
    [3, 4, 5, 6, 7, 8, 1, 9, 2],
  ),
  ordered(
    "order, NULLs placed last",
    (adapter) =>
      Bookable.on(adapter).order((b) => b.template.is(BookableTemplate).priceCents, "desc", { nulls: "last" }).order((b) => b.id),
    [1, 9, 2, 3, 4, 5, 6, 7, 8],
  ),
  ordered(
    "order by one target, then by the other",
    (adapter) =>
      Bookable.on(adapter)
        .order((b) => b.template.is(BookableTemplate).name)
        .order((b) => b.template.is(Service).name)
        .order((b) => b.id),
    [2, 9, 1, 4, 3, 5, 6, 7, 8],
  ),
  // comparisons
  bookables("compare with a value", (b) => b.template.is(BookableTemplate).priceCents.gte(1500), [1, 9]),
  bookables("neq skips rows with no value", (b) => b.template.is(BookableTemplate).name.neq("Yoga"), [2, 9]),
  bookables(
    "isNull: another target, no reference, a missing row, a NULL column",
    (b) => b.template.is(BookableTemplate).priceCents.isNull(),
    [2, 3, 4, 5, 6, 7, 8],
  ),
  bookables("compare with a column of the row itself", (b) => b.template.is(BookableTemplate).id.eq(b.id), [1, 2]),
  bookables("an aggregate at the end", (b) => b.template.is(BookableTemplate).classTagLinks.count().gte(2), [1]),
  bookables(
    "an aggregate over no row counts 0",
    (b) => b.template.is(BookableTemplate).classTagLinks.count().eq(0),
    [2, 3, 4, 5, 6, 7, 8],
  ),
  bookables("a further singular step", (b) => b.template.is(BookableTemplate).studio.name.eq("Downtown"), [1, 9]),
  // values
  {
    name: "pluck",
    read: async (adapter) => Bookable.on(adapter).order((b) => b.id).pluck((b) => b.template.is(BookableTemplate).name),
    expected: ["Yoga", "Boxing", null, null, null, null, null, null, "Pilates"],
  },
  {
    name: "select: both targets, a further step, aggregates",
    read: async (adapter) =>
      Bookable.on(adapter)
        .where((b) => b.id.in([1, 3, 5, 9]))
        .order((b) => b.id)
        .select((b) => ({
          template: b.template.is(BookableTemplate).name,
          service: b.template.is(Service).name,
          teacher: b.template.is(Service).teacher.name,
          tags: b.template.is(BookableTemplate).classTagLinks.count(),
          beginner: b.template.is(BookableTemplate).classTagLinks.count((l) => l.classTagId.eq(1)),
          lastTag: b.template.is(BookableTemplate).classTagLinks.max((l) => l.classTagId),
        }))
        .all(),
    expected: [
      { template: "Yoga", service: null, teacher: null, tags: 2, beginner: 1, lastTag: 2 },
      { template: null, service: "Massage", teacher: "Ada", tags: 0, beginner: 0, lastTag: null },
      { template: null, service: null, teacher: null, tags: 0, beginner: 0, lastTag: null },
      { template: "Pilates", service: null, teacher: null, tags: 1, beginner: 1, lastTag: 1 },
    ],
  },
  {
    name: "annotate",
    read: async (adapter) =>
      (
        await Bookable.on(adapter)
          .annotate((b) => ({
            price: b.template.is(BookableTemplate).priceCents,
            tags: b.template.is(BookableTemplate).classTagLinks.count(),
          }))
          .order((b) => b.id)
          .all()
      ).map((b) => [b.id, b.price, b.tags]),
    expected: [
      [1, 2000, 2],
      [2, null, 0],
      [3, null, 0],
      [4, null, 0],
      [5, null, 0],
      [6, null, 0],
      [7, null, 0],
      [8, null, 0],
      [9, 1500, 1],
    ],
  },
  // the narrowed member further along the path: its type column is on a
  // table inside the subquery, not on the row the query starts from
  {
    name: "through a belongsTo first",
    read: async (adapter) =>
      Enrollment.on(adapter)
        .order((e) => e.id)
        .select((e) => ({
          template: e.bookable.template.is(BookableTemplate).name,
          service: e.bookable.template.is(Service).name,
          studio: e.bookable.template.is(BookableTemplate).studio.name,
          tags: e.bookable.template.is(BookableTemplate).classTagLinks.count(),
        }))
        .all(),
    expected: [
      { template: "Yoga", service: null, studio: "Downtown", tags: 2 },
      { template: null, service: "Massage", studio: null, tags: 0 },
      { template: null, service: null, studio: null, tags: 0 },
      { template: null, service: null, studio: null, tags: 0 },
      { template: "Pilates", service: null, studio: "Downtown", tags: 1 },
    ],
  },
  {
    name: "through a hasOne that is the first row of an ordered relation",
    read: async (adapter) =>
      ClassTag.on(adapter)
        .order((t) => t.id)
        .select((t) => ({
          template: t.latestLink.template.is(BookableTemplate).name,
          service: t.latestLink.template.is(Service).name,
          classes: t.latestLink.template.is(BookableTemplate).bookables.count(),
        }))
        .all(),
    expected: [
      { template: "Pilates", service: null, classes: 1 },
      { template: null, service: "Coaching", classes: 0 },
    ],
  },
  {
    name: "a scalar inside another association's builder",
    read: (adapter) =>
      ids(
        Enrollment.on(adapter)
          .where((e) => e.bookable.some((b) => b.template.is(BookableTemplate).priceCents.gt(1800)))
          .order((e) => e.id),
      ),
    expected: [1],
  },
];
