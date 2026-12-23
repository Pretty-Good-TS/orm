import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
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
import { Room, Service as Slot, Slip } from "../helpers/single-column.js";

// One target of a polymorphic member (docs/implemented/polymorphic-narrowing.md).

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

  test("a reference stored in one column has the same surface", () => {
    void Slip.where((s) => {
      expectTypeOf(s.text.is(Slot)).toEqualTypeOf<ExistsRef<Slot> & PathRefs<Slot, readonly []>>();
      expectTypeOf(s.json.is(Slot)).toEqualTypeOf<ExistsRef<Slot> & PathRefs<Slot, readonly []>>();
      return s.json.is(Slot).some((v) => v.price.gt(0));
    });
    void Slip.order((s) => s.text.is(Slot).area.name);
    // @ts-expect-error — not a target
    void Slip.where((s) => s.json.is(Studio).some());
    // @ts-expect-error — price is a Service column
    void Slip.where((s) => s.json.is(Room).some((r) => r.price.gt(0)));
  });

  test("an untyped builder stays untyped", () => {
    void Bookable.where((b: any) => b.template.is(BookableTemplate).some());
  });
});

class Pinned extends Model.define("Pinned", "pinned", {
  id: Column.Int32,
  kind: Column.PolymorphicRef.discriminator(() => [BookableTemplate, Service]),
  target: Column.Int32.pipe(Column.foreignKey(() => [BookableTemplate, Service])),
})
  .associations(
    (Base) =>
      class extends Base {
        subject = Association.belongsTo.polymorphic([BookableTemplate, Service], {
          type: () => this.kind,
          id: () => this.target,
        });
      },
  )
  .scope({ services: Model.scope((q) => q.where({ kind: "Booking::Service" }), { narrows: true }) })
  .base() {}

/** A plain column named `<member>Type` beside a reference in one column. */
class Ticket extends Model.define("Ticket", "tickets", {
  id: Column.Int32,
  subjectType: Column.Literal("vip", "standard"),
  subjectRef: Column.PolymorphicRef.json(() => [BookableTemplate, Service]),
})
  .associations(
    (Base) =>
      class extends Base {
        subject = Association.belongsTo.polymorphic([BookableTemplate, Service]);
      },
  )
  .base() {}

/** A hook that may write the type column. */
class Hooked extends Model.define("Hooked", "hooked", {
  id: Column.Int32,
  ...Column.PolymorphicRef.columns.id(Column.Int32)(
    { subjectType: "type", subjectId: "id" },
    () => [BookableTemplate, Service],
  ),
})
  .associations(
    (Base) =>
      class extends Base {
        subject = Association.belongsTo.polymorphic([BookableTemplate, Service]);
      },
  )
  .hooks({
    beforeUpdate: (draft) =>
      draft.subjectId === 0 ? draft.patch({ subjectType: "Booking::Service", subjectId: 1 }) : undefined,
  })
  .base() {}

type Loaded<Inst, I = {}> = Model.RecordType.Strict<Inst, I>;

describe("Preload.is: one target's entry", () => {
  test("takes what a belongsTo to the target takes, and checks it there", () => {
    void Bookable.includes({ template: Preload.is(BookableTemplate, {}) });
    void Bookable.includes({ template: Preload.is(BookableTemplate, { classTagLinks: { classTag: {} }, studio: {} }) });
    void Bookable.includes({ template: Preload.is(Service, Service.scopes.active) });
    void Bookable.includes({ template: Preload.is(Service, Model.or(Service.scopes.active, Service.scopes.streamed)) });
    void Bookable.includes({ template: Preload.is(Service, Model.scoped(Service.scopes.named("x"), { teacher: {} })) });
    void Bookable.includes({ template: Preload.is(Service, Preload.annotate(Service, (s) => ({ label: s.name }))) });
    void Bookable.includes({ template: Preload.is(Service, Preload.spec(Service, { teacher: {} })) });
    void Bookable.includes({
      template: Preload.is(BookableTemplate, { classTagLinks: Preload.aggregate(ClassTagLink, (l) => l.count()) }),
    });
    // @ts-expect-error — studio is BookableTemplate's
    void Preload.is(Service, { studio: {} });
    // @ts-expect-error — a grandchild is checked too
    void Preload.is(BookableTemplate, { classTagLinks: { nothing: {} } });
    // @ts-expect-error — another model's scope
    void Preload.is(Service, BookableTemplate.scopes.priced);
    // @ts-expect-error — the annotation would hide the record's own column
    void Preload.is(Service, Preload.annotate(Service, (s) => ({ name: s.status })));
    // @ts-expect-error — not a model
    void Preload.is("Booking::Service", {});
  });

  test("the member takes entries of its own targets, `{}`, and nothing else", () => {
    void Bookable.includes({ template: [{}, Preload.is(Service, {}), Preload.is(BookableTemplate, { studio: {} })] });
    // @ts-expect-error — Studio is not a target
    void Bookable.includes({ template: Preload.is(Studio, {}) });
    // @ts-expect-error — nor inside an array
    void Bookable.includes({ template: [Preload.is(Service, {}), Preload.is(Studio, {})] });
    // @ts-expect-error — an object keyed by hand is not an entry
    void Bookable.includes({ template: { "Booking::Service": {} } });
    // @ts-expect-error — a child belongs to one target
    void Bookable.includes({ template: { studio: {} } });
    // @ts-expect-error — so does a scope
    void Bookable.includes({ template: Service.scopes.active });
    // @ts-expect-error — and a scoped tree
    void Bookable.includes({ template: Model.scoped(Service.scopes.active, {}) });
    // @ts-expect-error — the member is singular: nothing to aggregate
    void Bookable.includes({ template: Preload.aggregate(Service, (s) => s.count()) });
    // @ts-expect-error — an entry is singular too
    void Bookable.includes({ template: Preload.is(Service, Preload.aggregate(Service, (s) => s.count())) });
    // @ts-expect-error — a member with one target takes its value directly
    void Enrollment.includes({ bookable: Preload.is(Bookable, {}) });
    // @ts-expect-error — an entry is a member's value, not a tree
    void Bookable.includes(Preload.is(Service, {}));
  });
});

describe("reading the member", () => {
  test("not included: is(Target) is an unloaded belongsTo handle", async () => {
    const row = (await Bookable.first())!;
    expectTypeOf(await row.template.is(Service)).toEqualTypeOf<Loaded<Service> | undefined>();
    expectTypeOf(await row.template.is(Service).active()).toEqualTypeOf<Loaded<Service> | undefined>();
    // @ts-expect-error — not loaded
    void row.template.is(Service).name;
    // @ts-expect-error — not a target
    void row.template.is(Studio);
    // @ts-expect-error — a scope of the other target
    void row.template.is(Service).priced();
  });

  test("no scoped entry: the member is loaded, each target with its own children", async () => {
    const row = (await Bookable.includes({
      template: [Preload.is(BookableTemplate, { classTagLinks: { classTag: {} } }), Preload.is(Service, { teacher: {} })],
    }).first())!;
    const template = row.template!.is(BookableTemplate);
    expectTypeOf(template!.classTagLinks[0]!.classTag.name).toExtend<string>();
    expectTypeOf(row.template!.is(Service)!.teacher?.name).toExtend<string | undefined>();
    // the row may name the other target
    // @ts-expect-error — possibly undefined
    void row.template!.is(Service).name;
    // studio was not asked for
    // @ts-expect-error — not loaded
    void template!.studio.name;
    // a loaded target answers its scopes from memory
    expectTypeOf(row.template!.is(Service)!.active()!.name).toExtend<string>();
    if (Model.is(row.template, Service)) expectTypeOf(row.template.teacher?.name).toExtend<string | undefined>();
    // the pair is nullable, so the member may be absent
    // @ts-expect-error — possibly undefined
    void row.template.is(Service);
  });

  test("a required member is loaded without undefined, and is(Target) still may be", async () => {
    const link = (await ClassTagLink.includes({ template: Preload.is(Service, {}) }).first())!;
    expectTypeOf(link.template.id).toExtend<number>();
    // @ts-expect-error — the link may be of a BookableTemplate
    void link.template.is(Service).name;
  });

  test("a scoped entry unloads the member and serves its scope through is", async () => {
    const row = (await Bookable.includes({
      template: [
        Preload.is(BookableTemplate, { studio: {} }),
        Preload.is(Service, Model.scoped(Service.scopes.active, { teacher: {} })),
      ],
    }).first())!;
    // @ts-expect-error — a Service that is not active was not loaded
    void row.template.id;
    expectTypeOf(row.template.ref?.type).toEqualTypeOf<"Booking::BookableTemplate" | "Booking::Service" | undefined>();
    expectTypeOf(row.template.is(BookableTemplate)!.studio.name).toExtend<string>();
    expectTypeOf(row.template.is(Service).active()!.teacher?.name).toExtend<string | undefined>();
    // @ts-expect-error — the bare target is a larger set than was loaded
    void row.template.is(Service).name;
    // @ts-expect-error — another scope was not loaded
    void row.template.is(Service).streamed().name;
  });

  test("a typed-any builder and an any record degrade without errors", () => {
    void ((row: any) => row.template.is(Service).name);
  });
});

describe("the type column narrows the member", () => {
  const services = ClassTagLink.where({ templateType: Service.modelName });

  test("a loaded member is the pinned target's record", async () => {
    const link = (await services.includes({ template: Preload.is(Service, { teacher: {} }) }).first())!;
    expectTypeOf(link.template.status).toExtend<string>();
    expectTypeOf(link.template.teacher?.name).toExtend<string | undefined>();
    // @ts-expect-error — priceCents is a BookableTemplate column
    void link.template.priceCents;
    expectTypeOf(link.template.is(Service)!.teacher?.name).toExtend<string | undefined>();
    expectTypeOf(link.template.is(BookableTemplate)).toEqualTypeOf<undefined>();
    // @ts-expect-error — still not a target
    void link.template.is(Studio);
    // without the condition it is either target
    const either = (await ClassTagLink.includes({ template: {} }).first())!;
    // @ts-expect-error — status is a Service column
    void either.template.status;
  });

  test("an unloaded member loads as the pinned target, and its stored reference names it", async () => {
    const link = (await services.first())!;
    expectTypeOf(await link.template).toEqualTypeOf<Loaded<Service>>();
    expectTypeOf(link.template.ref!.type).toEqualTypeOf<"Booking::Service">();
    // is(Target) stays the handle it is on every unloaded member
    expectTypeOf(await link.template.is(BookableTemplate)).toEqualTypeOf<Loaded<BookableTemplate> | undefined>();
  });

  test("through a list, a scope that narrows, narrow(), and a stored value", async () => {
    const both = (await ClassTagLink.where({ templateType: [Service.modelName, BookableTemplate.modelName] })
      .includes({ template: {} })
      .first())!;
    // @ts-expect-error — either of the two
    void both.template.status;
    const one = (await ClassTagLink.where({ templateType: [Service.modelName] }).includes({ template: {} }).first())!;
    void one.template.status;
    const narrowed = (await ClassTagLink.relation()
      .narrow<{ templateType: "Booking::Service" }>()
      .includes({ template: {} })
      .first())!;
    void narrowed.template.status;
    const wide = (await ClassTagLink.relation()
      .narrow<{ templateType: "Booking::Service" | "Booking::BookableTemplate" }>()
      .includes({ template: {} })
      .first())!;
    // @ts-expect-error — either of the two
    void wide.template.status;
    const same = (await ClassTagLink.where({ templateType: one.templateType }).includes({ template: {} }).first())!;
    void same.template.status;
    const scoped = (await Pinned.services().includes({ subject: {} }).first())!;
    void scoped.subject.status;
    const groups = await ClassTagLink.groupBy((l) => l.templateType).all();
    expectTypeOf(await groups.get("Booking::Service")![0]!.template).toEqualTypeOf<Loaded<Service>>();
  });

  test("a type column the member picked by name", async () => {
    const row = (await Pinned.where({ kind: Service.modelName }).includes({ subject: {} }).first())!;
    void row.subject.status;
  });

  test("a plain column named <member>Type says nothing about a member stored in one column", async () => {
    const row = (await Ticket.where({ subjectType: "vip" }).includes({ subject: {} }).first())!;
    expectTypeOf(row.subject).toEqualTypeOf<Loaded<Ticket, { subject: {} }>["subject"]>();
    expectTypeOf(row.subject).not.toBeNever();
  });

  test("a hook that may write the type column does not bring the old narrowing back", async () => {
    const row = (await Hooked.where({ subjectType: Service.modelName }).first())!;
    const moved = await row.update({ subject: (await BookableTemplate.first())! });
    expectTypeOf<"Booking::BookableTemplate">().toExtend<Column.Untagged<typeof moved.subjectType>>();
    void moved.subject.priceCents;
  });

  test("a nullable type column does not narrow yet", async () => {
    const row = (await Bookable.where({ templateType: Service.modelName }).includes({ template: {} }).first())!;
    // @ts-expect-error — criteria do not narrow a nullable column
    void row.template!.status;
  });

  test("an entry for the excluded target is accepted", async () => {
    const link = (await services.includes({ template: Preload.is(BookableTemplate, { studio: {} }) }).first())!;
    void link.template.status;
  });

  test("a narrowed record serves whatever asks for the wide one", async () => {
    const loaded = (_: Preload.Resolved<typeof ClassTagLink, { template: {} }>) => {};
    const plain = (_: Model.RecordType<ClassTagLink>) => {};
    const strict = (_: Loaded<ClassTagLink>) => {};
    const link = (await services.includes({ template: {} }).first())!;
    loaded(link);
    plain(link);
    const bare = (await services.first())!;
    plain(bare);
    strict(bare);
  });

  test("a new record drops the narrowing its member no longer has", async () => {
    const link = (await services.includes({ template: {} }).first())!;
    // include refetches the row, whose type column may have changed since
    // @ts-expect-error — either target
    void (await link.include({ template: {} })).template.status;
    // @ts-expect-error — and keepColumns takes the reference from the new row
    void (await link.include.keepColumns({ template: {} })).template.status;
    const moved = await link.update({ template: (await BookableTemplate.first())! });
    void moved.template.priceCents;
    expectTypeOf(moved.templateType).toExtend<"Booking::Service" | "Booking::BookableTemplate">();
    expectTypeOf<"Booking::BookableTemplate">().toExtend<Column.Untagged<typeof moved.templateType>>();
    const touched = await link.update({ classTagId: 2 });
    void touched.template.status;
    const typed = await link.update({ templateType: BookableTemplate.modelName, templateId: 1 });
    expectTypeOf((await typed.template).priceCents).toExtend<number | null>();
  });
});

describe("a member a write built", () => {
  test("is the passed or inserted record, has is(Target), and serves a demand for the member", async () => {
    const service = (await Service.includes({ teacher: {} }).first())!;
    const whole = (_: Preload.Resolved<typeof Bookable, { template: {} }>) => {};
    const nothing = (_: Preload.Resolved<typeof Bookable, {}>) => {};
    const passed = await Bookable.create({ id: 1, title: "t", template: service });
    // the passed record keeps its loaded branches on the member
    void passed.template.teacher?.name;
    expectTypeOf(passed.template.is(Service)!.name).toExtend<string>();
    expectTypeOf(passed.template.is(BookableTemplate)!.priceCents).toExtend<number | null>();
    expectTypeOf<undefined>().toExtend<ReturnType<typeof passed.template.is>>();
    // @ts-expect-error not a target
    void (() => passed.template.is(Studio));
    whole(passed);
    nothing(passed);
    const inserted = await Bookable.create({
      id: 1,
      title: "t",
      template: Service.values({ id: 1, teacherId: null, name: "n", status: "active", online: true }),
    });
    void inserted.template.is(Service);
    whole(inserted);
    const updated = await passed.update({ template: (await BookableTemplate.first())! });
    void updated.template.is(BookableTemplate);
    whole(updated);
    const parent = await Service.create({
      id: 1,
      teacherId: null,
      name: "n",
      status: "active",
      online: true,
      bookables: [{ id: 1, title: "child" }],
    });
    void parent.bookables[0]!.template.is(Service);
    whole(parent.bookables[0]!);
  });
});

describe("merging entries", () => {
  const links = Preload.is(BookableTemplate, { classTagLinks: {} });
  const studio = Preload.is(BookableTemplate, { studio: {} });
  const active = Preload.is(Service, Model.scoped(Service.scopes.active, { teacher: {} }));
  const streamed = Preload.is(Service, Service.scopes.streamed);

  test("an entry with a whole load, in both orders", async () => {
    const one = (await Bookable.includes({ template: [{}, links] }).first())!;
    const two = (await Bookable.includes({ template: links }).includes({ template: {} }).first())!;
    void one.template!.is(BookableTemplate)!.classTagLinks[0];
    void two.template!.is(BookableTemplate)!.classTagLinks[0];
    expectTypeOf(one.template!.id).toExtend<number>();
  });

  test("two entries of one target: every child, through every door", async () => {
    const check = (row: Preload.Resolved<typeof Bookable, { template: [typeof links, typeof studio] }>) => {
      const template = row.template!.is(BookableTemplate)!;
      void template.classTagLinks[0];
      void template.studio.name;
    };
    check((await Bookable.includes({ template: [links, studio] }).first())!);
    check((await Bookable.includes([{ template: links }, { template: studio }]).first())!);
    check((await Bookable.includes({ template: links }).includes({ template: studio }).first())!);
    check((await Bookable.includes(Preload.spec(Bookable, { template: links }, { template: studio })).first())!);
    const first = (await Bookable.includes({ template: links }).first())!;
    check(await first.include({ template: studio }));
    check((await Bookable.include([first], { template: studio }))[0]!);
    // @ts-expect-error — one of the two is not loaded
    check(first);
    // the same child, deeper
    const deeper = (await Bookable.includes({
      template: [links, Preload.is(BookableTemplate, { classTagLinks: { classTag: {} } })],
    }).first())!;
    void deeper.template!.is(BookableTemplate)!.classTagLinks[0]!.classTag.name;
  });

  test("two scopes of one target OR; the same scope twice is itself; a whole target absorbs a scope", async () => {
    const either = (await Bookable.includes({ template: [active, streamed] }).first())!;
    expectTypeOf(either.template.is(Service).active()!.teacher?.name).toExtend<string | undefined>();
    expectTypeOf(either.template.is(Service).streamed()!.name).toExtend<string>();
    // @ts-expect-error — still scoped
    void either.template.is(Service).name;
    const twice = (await Bookable.includes({ template: streamed }).includes({ template: streamed }).first())!;
    const once = (await Bookable.includes({ template: streamed }).first())!;
    expectTypeOf(twice.template.is(Service)).toEqualTypeOf<ReturnType<typeof serviceOf<typeof once>>>();
    const absorbed = (await Bookable.includes({ template: [active, Preload.is(Service, {})] }).first())!;
    expectTypeOf(absorbed.template!.is(Service)!.teacher?.name).toExtend<string | undefined>();
    expectTypeOf(absorbed.template!.id).toExtend<number>();
  });

  test("a whole load absorbs every scope, whenever it was merged", async () => {
    const whole = (_: Preload.Resolved<typeof Bookable, { template: {} }>) => {};
    whole((await Bookable.includes({ template: [{}, active] }).first())!);
    whole((await Bookable.includes({ template: active }).includes({ template: {} }).first())!);
    const both = (await Bookable.includes({ template: {} }).includes({ template: links }).includes({ template: active }).first())!;
    whole(both);
    expectTypeOf(both.template!.is(Service)!.teacher?.name).toExtend<string | undefined>();
    void both.template!.is(BookableTemplate)!.classTagLinks[0];
    const record = (await Bookable.includes({ template: {} }).first())!;
    whole(await record.include({ template: streamed }));
    // the merged spec is an include value like any other
    whole((await Bookable.includes(Preload.spec(Bookable, { template: {} }, { template: active })).first())!);
  });

  test("a merge serves each part's demand, and a part alone does not serve the merge", async () => {
    const wantsLinks = Preload.fn(Preload.spec(Bookable, { template: links }), (row) => {
      void row.template?.is(BookableTemplate)?.classTagLinks[0];
    });
    const wantsActive = Preload.fn(Preload.spec(Bookable, { template: active }), (row) => {
      void row.template?.is(Service);
      return row;
    });
    const both = Preload.fn(Preload.spec(Bookable, wantsLinks.preloadSpec, wantsActive.preloadSpec), (row) => {
      wantsActive(row);
      // one target's entry does not ask for the other targets whole once
      // they have a scope: the member is unloaded, and links needs it loaded
      // @ts-expect-error
      wantsLinks(row);
      expectTypeOf(row.template).not.toBeAny();
    });
    const merged = (await Bookable.includes(both.preloadSpec).first())!;
    both(merged);
    wantsActive(merged);
    const linksOnly = (await Bookable.includes(wantsLinks.preloadSpec).first())!;
    wantsLinks(linksOnly);
    // a whole load of Service serves its scope, but its teacher was not loaded
    // @ts-expect-error — teacher is missing
    wantsActive(linksOnly);
    // @ts-expect-error — nothing loaded
    wantsLinks((await Bookable.first())!);
  });

  test("a demand written by hand with Preload.Is", async () => {
    type Row = Preload.Resolved<typeof Bookable, { template: Preload.Is<typeof BookableTemplate, { classTagLinks: {} }> }>;
    const read = (row: Row) => void row.template?.is(BookableTemplate)?.classTagLinks[0];
    read((await Bookable.includes({ template: links }).first())!);
    read((await Bookable.includes({ template: [links, studio, Preload.is(Service, { teacher: {} })] }).first())!);
    // @ts-expect-error — another target's child does not serve it
    read((await Bookable.includes({ template: Preload.is(Service, { teacher: {} }) }).first())!);
  });
});
/** The type of `is(Service)` on a record, for comparing two records'. */
declare const serviceOf: <R extends { template: { is(target: typeof Service): unknown } }>(
  row: R,
) => R["template"] extends { is: infer Is } ? (Is extends { (target: typeof Service): infer H } ? H : never) : never;

describe("serialization", () => {
  test("each target with its own entry's children; no key when an entry is scoped", async () => {
    const row = (await Bookable.includes({ template: Preload.is(BookableTemplate, { studio: {} }) }).first())!;
    const out = row.toJSON().template;
    expectTypeOf<null>().toExtend<typeof out>();
    if (out !== null && "studio" in out) expectTypeOf(out.studio.name).toEqualTypeOf<string>();
    if (out !== null && "status" in out) {
      expectTypeOf(out.status).toEqualTypeOf<"active" | "retired">();
      // @ts-expect-error — teacher was not loaded
      void out.teacher;
    }
    const scoped = (await Bookable.includes({ template: Preload.is(Service, Service.scopes.active) }).first())!;
    // @ts-expect-error — the member is unloaded
    void scoped.toJSON().template;
  });
});

describe("the reserved name", () => {
  test("a scope, and an annotation, may not be named is", () => {
    // @ts-expect-error — a polymorphic member's is(Target) would hide it
    void Model.define("X", "xs", { id: Column.Int32 }).scope({ is: (q) => q });
    // @ts-expect-error — same
    void Service.annotate((s) => ({ is: s.name }));
  });
});
