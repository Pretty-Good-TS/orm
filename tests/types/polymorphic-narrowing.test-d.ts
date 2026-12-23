import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import type { ExistsRef } from "../../src/model/Relation.js";
import {
  Bookable,
  BookableTemplate,
  ClassTagLink,
  Enrollment,
  Service,
  Studio,
} from "../helpers/narrowing.js";

// One target of a polymorphic member (docs/designing/polymorphic-narrowing.md).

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
