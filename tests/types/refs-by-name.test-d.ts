import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import type Payload from "../../src/model/Payload.js";
import Preload from "../../src/model/Preload.js";
import type * as Record_ from "../../src/model/Record.js";
import type { ColumnValues, Criteria, WhereRefs } from "../../src/model/Relation.js";
import { Note, PaymentMethod, User } from "../helpers/models.js";

// The refs types filter keys by NAME against the chain-carried key sets
// (traits.md "`.associations`": the refs refactor). Nothing here reads
// `Inst[K]` in an `as` clause, which is what lets a heritage scope filter
// through an association whose target points back (probe D2).

// D2: the parent points back with an inverse selector, both sides declare
// their member in `.associations`, and the child's heritage scope filters
// through the parent.
class Bookable extends Model.define("Bookable", "bookables", {
  id: Column.Int32.pipe(Column.generated),
  public: Column.Boolean,
})
  .associations(
    (Base) =>
      class extends Base {
        bookings = Association.hasMany(Booking, { inverse: (b) => b.bookable });
      },
  )
  .scope({
    open: (q) => q.where({ public: true }),
  })
  .base() {}

class Booking extends Model.define("Booking", "bookings", {
  id: Column.Int32.pipe(Column.generated),
  bookableId: Column.Int32.pipe(Column.foreignKey(() => Bookable)),
  startsAt: Column.Instant,
  seats: Column.Int32,
  touched: Column.Int32,
  closed: Column.Int32,
})
  .associations(
    (Base) =>
      class extends Base {
        bookable = Association.belongsTo(Bookable);
      },
  )
  .scope({
    upcoming: (q) => q.where((b) => b.bookable.some((p) => p.public.eq(true))),
  })
  // the counter-cache shape (the one-slice reason): chain bodies querying
  // through the parent and writing to it, in return position, where the
  // return type is inferred while the heritage is being resolved
  .generate({
    seats: (draft, q) => q.where((b) => b.bookable.some((p) => p.public.eq(true))).count(),
    touched: (draft, q) => {
      void q.includes({ bookable: {} }).first();
      return Bookable.where({ id: draft.bookableId }).updateAll({ public: false });
    },
  })
  // a parent record's columns read through RecordType<Parent>; the
  // `parent.update(...)` call from here is pinned once hooks are chain
  // blocks (hooks.test-d.ts): its cycle runs through the body-hook
  // signatures the `.hooks` step replaces
  .generate({
    closed: () => (((parent: Model.RecordType<Bookable>) => parent.public)(null!) ? 1 : 0),
  })
  .base() {
  // a body method writing to the parent through RecordType<Parent>
  closeParent(parent: Model.RecordType<Bookable>) {
    return parent.update({ public: false });
  }
}

describe("refs by name", () => {
  test("a child heritage scope filters through a parent that points back", () => {
    expectTypeOf(Booking.upcoming).toBeFunction();
    void Booking.upcoming().where((b) => b.bookable.public.eq(true));
    void Bookable.open().where((p) => p.bookings.some((b) => b.seats.gt(1)));
  });

  test("the key sets are the fixtures' columns and associations", () => {
    expectTypeOf<keyof WhereRefs<User>>().toEqualTypeOf<
      | "id"
      | "email"
      | "role"
      | "paymentMethods"
      | "profile"
      | "notes"
      | "pinnedNote"
      | "memberships"
      | "organizations"
      | "primaryOrganization"
      | "features"
    >();
    expectTypeOf<keyof ColumnValues<User>>().toEqualTypeOf<"id" | "email" | "role">();
    expectTypeOf<keyof Criteria<User>>().toEqualTypeOf<"id" | "email" | "role">();
    expectTypeOf<keyof Model.Includes<User>>().toEqualTypeOf<
      | "paymentMethods"
      | "profile"
      | "notes"
      | "pinnedNote"
      | "memberships"
      | "organizations"
      | "primaryOrganization"
      | "features"
      | typeof Record_.annotationsKey
      | typeof Record_.specKey
      | typeof Record_.entriesKey
      | typeof Symbol.iterator
    >();
    // the polymorphic member and its reference columns: the member is a
    // key by name whose ref surface only picks a target
    expectTypeOf<keyof WhereRefs<Note>>().toEqualTypeOf<"id" | "subjectType" | "subjectId" | "body" | "subject">();
    expectTypeOf<keyof WhereRefs<Note>["subject"]>().toEqualTypeOf<"is">();
    expectTypeOf<keyof Model.Includes<Note>>().toEqualTypeOf<
      | "subject"
      | typeof Record_.annotationsKey
      | typeof Record_.specKey
      | typeof Record_.entriesKey
      | typeof Symbol.iterator
    >();
    expectTypeOf<keyof Model.Values<PaymentMethod>>().toEqualTypeOf<
      "id" | "userId" | "kind" | "status" | "chargesCount" | "user" | "charges" | "notes"
    >();
    // every association is a slot key by name; a plural member's slot is
    // `never` (the kind test sits in the value, never in the key filter)
    type ChangeKeys = keyof Model.Changes<PaymentMethod>;
    expectTypeOf<ChangeKeys>().toExtend<
      "userId" | "kind" | "status" | "chargesCount" | "user" | "charges" | "notes"
    >();
    expectTypeOf<"userId" | "kind" | "status" | "chargesCount" | "user" | "charges" | "notes">().toExtend<ChangeKeys>();
    expectTypeOf<Model.Changes<PaymentMethod>["charges"]>().toEqualTypeOf<undefined>();
    expectTypeOf<Model.Changes<PaymentMethod>["user"]>().not.toEqualTypeOf<undefined>();
    expectTypeOf<keyof Model.Serialized<User>>().toEqualTypeOf<"id" | "email" | "role">();
    expectTypeOf<keyof Model.Serialized<User, { profile: {} }>>().toEqualTypeOf<
      "id" | "email" | "role" | "profile"
    >();
  });

  test("drafts and resolved preloads inherit the key sets", () => {
    expectTypeOf<keyof Payload.DraftColumns<Model.Draft<User>>>().toEqualTypeOf<"id" | "email" | "role">();
    const spec = Preload.spec(User, { profile: {} });
    type Loaded = Preload.Resolved<typeof spec>;
    expectTypeOf<keyof Criteria<Loaded>>().toEqualTypeOf<"id" | "email" | "role">();
  });

  test("an instance type carrying no key sets is refused where a refs type is built over it", () => {
    type Plain = { id: number; name: string };
    expectTypeOf<WhereRefs<Plain>>().toHaveProperty("~orm.typeError");
    expectTypeOf<Criteria<Plain>>().toHaveProperty("~orm.typeError");
    expectTypeOf<Model.Values<Plain>>().toHaveProperty("~orm.typeError");
    expectTypeOf<Model.Includes<Plain>>().toHaveProperty("~orm.typeError");
  });

  test("creating the parent from the child's chain body is the other inherent cycle", () => {
    // `Values<Parent>` must read every member's kind to find the required
    // slots, and the parent's has-many mentions the child; the cure is
    // `insertAll` (no slots) or a static on the parent
    // @ts-expect-error TS2506: the parent's member types are read while this base resolves
    class Child extends Model.define("Child", "children", {
      id: Column.Int32.pipe(Column.generated),
      parentId: Column.Int32.pipe(Column.foreignKey(() => Parent)),
      n: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            parent = Association.belongsTo(Parent);
          },
      )
      .generate({
        // @ts-expect-error the create payload reads the parent's members
        n: () => Parent.create({ open: true }).then(() => 1),
      })
      .base() {}
    class Parent extends Model.define("Parent", "parents", {
      id: Column.Int32.pipe(Column.generated),
      open: Column.Boolean,
    })
      .associations(
        (Base) =>
          class extends Base {
            // @ts-expect-error TS7022: referenced in its own initializer through Child's heritage
            children = Association.hasMany(Child, { inverse: (c) => c.parent });
          },
      )
      .base() {}
    void Child;
    void Parent;
    // the cure: the slot-less door
    void Model.define("Other", "others", {
      id: Column.Int32.pipe(Column.generated),
      n: Column.Int32,
    }).generate({ n: () => Parent.insertAll([{ open: true }]) });
  });

  test("a child heritage reaching the parent's has-many back to the child is the one inherent cycle", () => {
    // @ts-expect-error TS2506: the parent's member type needs the child's instance
    class Loop extends Model.define("Loop", "loops", {
      id: Column.Int32.pipe(Column.generated),
      holderId: Column.Int32.pipe(Column.foreignKey(() => Holder)),
    })
      .associations(
        (Base) =>
          class extends Base {
            holder = Association.belongsTo(Holder);
          },
      )
      .scope({
        // @ts-expect-error the parent's has-many is any here (TS7022 at its declaration)
        busy: (q) => q.where((l) => l.holder.some((h) => h.loops.some((x) => x.id.gt(0)))),
      })
      .base() {}
    class Holder extends Model.define("Holder", "holders", {
      id: Column.Int32.pipe(Column.generated),
    })
      .associations(
        (Base) =>
          class extends Base {
            // @ts-expect-error TS7022: referenced in its own initializer through Loop's heritage
            loops = Association.hasMany(Loop, { inverse: (l) => l.holder });
          },
      )
      .base() {}
    void Loop;
    void Holder;
  });
});
