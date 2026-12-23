import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

// The cast of docs/partially-implemented/polymorphic-narrowing.md: a class on a
// schedule (Bookable) belongs polymorphically to its template, over the
// type/id column pair. Shared by the in-memory tests, the PGlite parity
// tests and the type tests. Model names are Rails class names, which the
// pair layout stores whole.

export class Studio extends Model.define("Studio", "studios", {
  id: Column.Int32,
  name: Column.String,
}).base() {}

export class Teacher extends Model.define("Teacher", "teachers", {
  id: Column.Int32,
  name: Column.String,
}).base() {}

export class ClassTag extends Model.define("ClassTag", "class_tags", {
  id: Column.Int32,
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        // the first row of an ordered relation, whose own member is polymorphic
        latestLink = Association.hasOne(
          ClassTagLink.order((l) => l.id, "desc"),
          { inverse: (l) => l.classTag },
        );
      },
  )
  .base() {}

export class BookableTemplate extends Model.define("Booking::BookableTemplate", "bookable_templates", {
  id: Column.Int32,
  studioId: Column.Int32,
  name: Column.String,
  priceCents: Column.Nullable(Column.Int32),
})
  .associations(
    (Base) =>
      class extends Base {
        studio = Association.belongsTo(Studio);
        classTagLinks = Association.hasMany(ClassTagLink, { inverse: (l) => l.template });
        bookables = Association.hasMany(Bookable, { inverse: (b) => b.template });
      },
  )
  .scope({ priced: (q) => q.where((t) => t.priceCents.isNotNull()) })
  .base() {}

export class Service extends Model.define("Booking::Service", "services", {
  id: Column.Int32,
  teacherId: Column.Nullable(Column.Int32),
  name: Column.String,
  status: Column.Literal("active", "retired"),
  online: Column.Boolean,
})
  .associations(
    (Base) =>
      class extends Base {
        teacher = Association.belongsTo(Teacher);
        bookables = Association.hasMany(Bookable, { inverse: (b) => b.template });
      },
  )
  .scope({
    active: (q) => q.where({ status: "active" }),
    streamed: (q) => q.where({ online: true }),
    named: (q) => (name: string) => q.where({ name }),
    taught: (q) => (by: string) => q.where((s) => s.teacher.some((t) => t.name.eq(by))),
  })
  .base() {}

/** The pair is nullable here: a class may have no template yet. */
export class Bookable extends Model.define("Booking::Bookable", "bookables", {
  id: Column.Int32,
  ...Column.PolymorphicRef.columns.nullable({ templateType: "type", templateId: "id" }, () => [
    BookableTemplate,
    Service,
  ]),
  title: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        template = Association.belongsTo.polymorphic([BookableTemplate, Service]);
        enrollments = Association.hasMany(Enrollment, { inverse: (e) => e.bookable });
      },
  )
  .base() {}

/** The pair is not nullable here: every link names its template. */
export class ClassTagLink extends Model.define("Permissions::ClassTagLink", "class_tag_links", {
  id: Column.Int32,
  classTagId: Column.Int32,
  ...Column.PolymorphicRef.columns({ templateType: "type", templateId: "id" }, () => [
    BookableTemplate,
    Service,
  ]),
})
  .associations(
    (Base) =>
      class extends Base {
        classTag = Association.belongsTo(ClassTag);
        template = Association.belongsTo.polymorphic([BookableTemplate, Service]);
      },
  )
  .base() {}

/** One plain belongsTo away from the polymorphic member. */
export class Enrollment extends Model.define("Enrollment", "enrollments", {
  id: Column.Int32,
  bookableId: Column.Nullable(Column.Int32),
})
  .associations(
    (Base) =>
      class extends Base {
        bookable = Association.belongsTo(Bookable);
      },
  )
  .base() {}

export const narrowingModels = [
  Studio,
  Teacher,
  ClassTag,
  BookableTemplate,
  Service,
  Bookable,
  ClassTagLink,
  Enrollment,
];

/** The tables in an order their inserts can follow. */
export const narrowingTables = narrowingModels.map((model) => model.table);

const template = "Booking::BookableTemplate";
const service = "Booking::Service";

/** Ids overlap between the two targets on purpose: template 1 and service
 * 1 both exist, so a query that forgot the type column finds a wrong row. */
export const narrowingSeed = () => ({
  studios: [
    { id: 1, name: "Downtown" },
    { id: 2, name: "Harbour" },
  ],
  teachers: [{ id: 1, name: "Ada" }],
  class_tags: [
    { id: 1, name: "beginner" },
    { id: 2, name: "outdoor" },
  ],
  bookable_templates: [
    { id: 1, studio_id: 1, name: "Yoga", price_cents: 2000 },
    { id: 2, studio_id: 2, name: "Boxing", price_cents: null },
    { id: 3, studio_id: 1, name: "Pilates", price_cents: 1500 },
  ],
  services: [
    { id: 1, teacher_id: 1, name: "Massage", status: "active", online: false },
    { id: 2, teacher_id: null, name: "Coaching", status: "retired", online: true },
  ],
  bookables: [
    { id: 1, template_type: template, template_id: 1, title: "Mon yoga" },
    { id: 2, template_type: template, template_id: 2, title: "Tue boxing" },
    { id: 3, template_type: service, template_id: 1, title: "Wed massage" },
    { id: 4, template_type: service, template_id: 2, title: "Thu coaching" },
    { id: 5, template_type: null, template_id: null, title: "No template" },
    { id: 6, template_type: template, template_id: 99, title: "Deleted template" },
    // half a reference is no reference
    { id: 7, template_type: template, template_id: null, title: "Type only" },
    { id: 8, template_type: null, template_id: 1, title: "Id only" },
    { id: 9, template_type: template, template_id: 3, title: "Fri pilates" },
  ],
  class_tag_links: [
    { id: 1, class_tag_id: 1, template_type: template, template_id: 1 },
    { id: 2, class_tag_id: 2, template_type: template, template_id: 1 },
    { id: 3, class_tag_id: 1, template_type: template, template_id: 3 },
    { id: 4, class_tag_id: 2, template_type: service, template_id: 2 },
  ],
  enrollments: [
    { id: 1, bookable_id: 1 },
    { id: 2, bookable_id: 3 },
    { id: 3, bookable_id: null },
    { id: 4, bookable_id: 5 },
    { id: 5, bookable_id: 9 },
  ],
});
