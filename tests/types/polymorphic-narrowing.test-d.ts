import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import type { ExistsRef, PathRefs, WhereRefs } from "../../src/model/Relation.js";
import {
  Bookable,
  BookableTemplate,
  ClassTagLink,
  Enrollment,
  Service,
  Studio,
  type Teacher,
} from "../helpers/narrowing.js";

// One target of a polymorphic member (docs/designing/polymorphic-narrowing.md).

describe("is(Target) in scalars", () => {
  test("the narrowed member has the whole surface of a belongsTo to the target", () => {
    void Service.where((s) => {
      // teacher is a plain belongsTo: the same type constructor, its target aside
      expectTypeOf(s.teacher).toExtend<ExistsRef<Teacher> & PathRefs<Teacher, readonly []>>();
      return s.teacher.some();
    });
    void Bookable.where((b) => {
      expectTypeOf(b.template.is(Service)).toEqualTypeOf<ExistsRef<Service> & PathRefs<Service, readonly []>>();
      return b.template.is(Service).some();
    });
  });

  test("columns, further steps and aggregates, in every position", async () => {
    void Bookable.order((b) => b.template.is(BookableTemplate).name)
      .order((b) => b.template.is(BookableTemplate).priceCents, "desc", { nulls: "last" })
      .order((b) => b.template.is(BookableTemplate).classTagLinks.count());
    void Bookable.where((b) => b.template.is(BookableTemplate).studio.name.eq("Downtown"));
    void Bookable.where((b) => b.template.is(BookableTemplate).classTagLinks.count().gte(2));
    // null for a row of another target, whatever the column's own nullability
    expectTypeOf(await Bookable.pluck((b) => b.template.is(Service).online)).toEqualTypeOf<(boolean | null)[]>();
    const [row] = await Bookable.annotate((b) => ({ tags: b.template.is(BookableTemplate).classTagLinks.count() })).all();
    expectTypeOf(row!.tags).toExtend<number>();
  });

  test("through a singular path", () => {
    void Enrollment.order((e) => e.bookable.template.is(BookableTemplate).name);
    void Enrollment.where((e) => e.bookable.template.is(BookableTemplate).classTagLinks.count().gt(0));
    // @ts-expect-error — not a target
    void Enrollment.order((e) => e.bookable.template.is(Studio).name);
    // @ts-expect-error — existence filters start at the row; nest them in some(...)
    void Enrollment.where((e) => e.bookable.template.is(BookableTemplate).some());
    expectTypeOf<keyof WhereRefs<Enrollment>["bookable"]["template"]>().toEqualTypeOf<"is">();
  });

  test("a group key is an own column, never a path", () => {
    // @ts-expect-error — as for every path ref
    void Bookable.groupBy((b) => b.template.is(BookableTemplate).name);
    void Bookable.groupBy((b) => b.templateType);
  });
});

describe("is(Target) in filters", () => {
  test("is takes each target and gives the filters of a belongsTo to it", () => {
    void Bookable.where((b) => {
      expectTypeOf(b.template.is(BookableTemplate)).toExtend<ExistsRef<BookableTemplate>>();
      expectTypeOf(b.template.is(Service)).toExtend<ExistsRef<Service>>();
      return b.template.is(BookableTemplate).some();
    });
    void Bookable.where((b) => b.template.is(BookableTemplate).some((t) => t.name.like("Yoga%")));
    void Bookable.where((b) => b.template.is(Service).none(Service.scopes.active));
    void Bookable.where((b) => b.template.is(Service).some(Service.scopes.named("Massage")));
    void Bookable.where((b) => b.template.is(BookableTemplate).every((t) => t.classTagLinks.some()));
    void ClassTagLink.where((l) => l.template.is(BookableTemplate).some((t) => t.id.eq(l.id)));
    void Enrollment.where((e) => e.bookable.some((b) => b.template.is(Service).some()));
  });

  test("a class that is not a target is refused at the argument", () => {
    // @ts-expect-error — Studio is a model, not a target of template
    void Bookable.where((b) => b.template.is(Studio).some());
    // @ts-expect-error — a target is named by its class, not by its model name
    void Bookable.where((b) => b.template.is("Booking::Service").some());
  });

  test("the filter is typed by the narrowed target", () => {
    // @ts-expect-error — active is a Service scope
    void Bookable.where((b) => b.template.is(BookableTemplate).some(Service.scopes.active));
    // @ts-expect-error — status is a Service column
    void Bookable.where((b) => b.template.is(BookableTemplate).some((t) => t.status.eq("active")));
    // @ts-expect-error — every needs a filter
    void Bookable.where((b) => b.template.is(BookableTemplate).every());
  });

  test("neither the member nor the narrowed member is a condition", () => {
    // @ts-expect-error — the member spans several tables
    void Bookable.where((b) => b.template);
    // @ts-expect-error — .some() asks whether the row's template is one
    void Bookable.where((b) => b.template.is(BookableTemplate));
    // @ts-expect-error — nor inside a combinator
    void Bookable.where((b) => Model.or(b.template.is(BookableTemplate), b.title.eq("x")));
  });

  test("the member answers nothing but is", () => {
    // @ts-expect-error — pick the target first
    void Bookable.where((b) => b.template.some());
    // @ts-expect-error — pick the target first
    void Bookable.where((b) => b.template.name.eq("Yoga"));
  });

  test("filtering through is does not narrow the result", async () => {
    const [row] = await Bookable.where((b) => b.template.is(Service).some()).all();
    expectTypeOf(row!).toEqualTypeOf<Model.RecordType.Strict<Bookable>>();
  });

  test("an untyped builder stays untyped", () => {
    void Bookable.where((b: any) => b.template.is(BookableTemplate).some());
  });
});
