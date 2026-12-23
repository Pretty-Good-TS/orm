import Model from "../../src/Model.js";
import type { WhereBuild } from "../../src/model/Relation.js";
import type Adapter from "../../src/query/Adapter.js";
import { Bookable, BookableTemplate, ClassTagLink, Enrollment, Service } from "./narrowing.js";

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
