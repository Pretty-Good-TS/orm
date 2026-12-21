import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { Note, Profile, User } from "../helpers/models.js";

// Association presence (writes.md §7): a belongsTo or polymorphic member
// reads it from its columns' nullability, a hasOne declares it
// (`Association.hasOne.required`), and it flows to every surface the member
// appears on: the lazy value, the loaded handle, the accepting form,
// toJSON, Model.is. Scoped singular sub-handles stay `| undefined` always.

class Owner extends Model.define("Owner", "owners", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        badge = Association.hasOne.required(Badge, { inverse: (b) => b.owner });
        sticker = Association.hasOne(Sticker, { inverse: (s) => s.owner });
        tasks = Association.hasMany(Task, { inverse: (t) => t.owner });
      },
  )
  .base() {}

class Badge extends Model.define("Badge", "badges", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  ownerId: Column.Int32.pipe(Column.foreignKey(() => Owner)),
  code: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        owner = Association.belongsTo(Owner);
      },
  )
  .scope({ gold: (q) => q.where({ code: "gold" }) })
  .base() {}

class Sticker extends Model.define("Sticker", "stickers", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  ownerId: Column.Int32.pipe(Column.foreignKey(() => Owner)),
})
  .associations(
    (Base) =>
      class extends Base {
        owner = Association.belongsTo(Owner);
      },
  )
  .base() {}

class Task extends Model.define("Task", "tasks", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  ownerId: Column.Int32.pipe(Column.foreignKey(() => Owner)),
  assigneeId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => Owner))),
  reviewer: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => Owner))),
  ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Owner, Badge]),
  ...Column.PolymorphicRef.columns.nullable({ topicType: "type", topicId: "id" }, () => [Owner, Badge]),
  ref: Column.PolymorphicRef.delimited(() => [Owner, Badge]),
  optionalRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [Owner, Badge])),
  doc: Column.PolymorphicRef.json(() => [Owner, Badge]),
  optionalDoc: Column.Nullable(Column.PolymorphicRef.json(() => [Owner, Badge])),
})
  .associations(
    (Base) =>
      class extends Base {
        owner = Association.belongsTo(Owner);
        assignee = Association.belongsTo(Owner);
        picked = Association.belongsTo(Owner, { foreignKey: () => this.reviewer });
        subject = Association.belongsTo.polymorphic([Owner, Badge]);
        topic = Association.belongsTo.polymorphic([Owner, Badge]);
        viaRef = Association.belongsTo.polymorphic([Owner, Badge], { ref: () => this.ref });
        viaOptionalRef = Association.belongsTo.polymorphic([Owner, Badge], { ref: () => this.optionalRef });
        viaDoc = Association.belongsTo.polymorphic([Owner, Badge], { ref: () => this.doc });
        viaOptionalDoc = Association.belongsTo.polymorphic([Owner, Badge], { ref: () => this.optionalDoc });
      },
  )
  .base() {}

type Missing<V> = Extract<V, undefined>;

describe("belongsTo reads presence from its key column", () => {
  test("lazy values: a non-nullable key is present, a nullable one may be missing", async () => {
    const task = (await Task.first())!;
    expectTypeOf<Missing<Awaited<typeof task.owner>>>().toEqualTypeOf<never>();
    expectTypeOf<Missing<Awaited<typeof task.assignee>>>().toEqualTypeOf<undefined>();
    // the absence is the LOAD's result, inside the lazy value: an unloaded
    // handle on an exact record is never itself undefined
    expectTypeOf<Missing<typeof task.assignee>>().toEqualTypeOf<never>();
    // ...while the accepting form may hold a loaded-and-absent value
    expectTypeOf<Missing<Model.RecordType<Task>["assignee"]>>().toEqualTypeOf<undefined>();
    // the picked key's nullability decides, not the default `<member>Id`
    expectTypeOf<Missing<Awaited<typeof task.picked>>>().toEqualTypeOf<undefined>();
    const owner: Model.RecordType<Owner> = await task.owner;
    void owner;
    // @ts-expect-error the assignee may be missing
    const assignee: Model.RecordType<Owner> = await task.assignee;
    void assignee;
  });

  test("loaded handles follow the same rule", async () => {
    const task = (await Task.includes({ owner: {}, assignee: {}, picked: {} }).first())!;
    void task.owner.name;
    void task.assignee?.name;
    void task.picked?.name;
    // @ts-expect-error the assignee may be missing
    void task.assignee.name;
    // @ts-expect-error the picked member may be missing
    void task.picked.name;
  });

  test("the fixtures: non-nullable keys stay present", async () => {
    const profile = (await Profile.includes({ user: {} }).first())!;
    void profile.user.email;
    const bare = (await Profile.first())!;
    expectTypeOf<Missing<Awaited<typeof bare.user>>>().toEqualTypeOf<never>();
  });
});

describe("polymorphic reads presence from its columns", () => {
  test("the three layouts, nullable and not", async () => {
    const task = (await Task.first())!;
    expectTypeOf<Missing<Awaited<typeof task.subject>>>().toEqualTypeOf<never>();
    expectTypeOf<Missing<Awaited<typeof task.topic>>>().toEqualTypeOf<undefined>();
    expectTypeOf<Missing<Awaited<typeof task.viaRef>>>().toEqualTypeOf<never>();
    expectTypeOf<Missing<Awaited<typeof task.viaOptionalRef>>>().toEqualTypeOf<undefined>();
    expectTypeOf<Missing<Awaited<typeof task.viaDoc>>>().toEqualTypeOf<never>();
    expectTypeOf<Missing<Awaited<typeof task.viaOptionalDoc>>>().toEqualTypeOf<undefined>();
    const loaded = (await Task.includes({ subject: {}, topic: {}, viaRef: {}, viaOptionalDoc: {} }).first())!;
    void loaded.subject.id;
    void loaded.viaRef.id;
    void loaded.topic?.id;
    void loaded.viaOptionalDoc?.id;
    // @ts-expect-error a nullable pair may be missing
    void loaded.topic.id;
    // @ts-expect-error a nullable ref may be missing
    void loaded.viaOptionalDoc.id;
  });

  test("the fixture's nullable spread gains the missing arm; Model.is narrows past it", async () => {
    const note = (await Note.includes({ subject: {} }).first())!;
    // @ts-expect-error the subject pair is nullable
    void note.subject.id;
    void note.subject?.id;
    if (Model.is(note.subject, User)) void note.subject.email;
    const bare = (await Note.first())!;
    expectTypeOf<Missing<Awaited<typeof bare.subject>>>().toEqualTypeOf<undefined>();
  });
});

describe("hasOne declares presence", () => {
  test("hasOne is optional, hasOne.required is present", async () => {
    const owner = (await Owner.first())!;
    expectTypeOf<Missing<Awaited<typeof owner.badge>>>().toEqualTypeOf<never>();
    expectTypeOf<Missing<Awaited<typeof owner.sticker>>>().toEqualTypeOf<undefined>();
    expectTypeOf<Missing<typeof owner.sticker>>().toEqualTypeOf<never>();
    const loaded = (await Owner.includes({ badge: {}, sticker: {} }).first())!;
    void loaded.badge.code;
    void loaded.sticker?.id;
    // @ts-expect-error an optional hasOne may be missing
    void loaded.sticker.id;
    // the inverse on the belongsTo side is unaffected
    const badge = (await Badge.includes({ owner: {} }).first())!;
    void badge.owner.name;
  });

  test("a scoped singular sub-handle stays possibly missing, required or not", async () => {
    const owner = (await Owner.first())!;
    expectTypeOf<Missing<Awaited<ReturnType<typeof owner.badge.gold>>>>().toEqualTypeOf<undefined>();
    expectTypeOf<Missing<ReturnType<typeof owner.badge.gold>>>().toEqualTypeOf<never>();
    const scoped = (await Owner.includes({ badge: Badge.scopes.gold }).first())!;
    expectTypeOf<Missing<ReturnType<typeof scoped.badge.gold>>>().toEqualTypeOf<undefined>();
    // the bare member under a scoped include is the lazy handle, still present
    expectTypeOf<Missing<Awaited<typeof scoped.badge>>>().toEqualTypeOf<never>();
  });

  test("the accepting form and toJSON carry presence", async () => {
    const loaded = (await Owner.includes({ badge: {}, sticker: {} }).first())!;
    const accepting: Model.RecordType<Owner, { badge: {}; sticker: {} }> = loaded;
    void accepting.badge.code;
    expectTypeOf(loaded.toJSON().badge).toEqualTypeOf<Model.Serialized<Badge>>();
    expectTypeOf(loaded.toJSON().sticker).toEqualTypeOf<Model.Serialized<Sticker> | null>();
    const task = (await Task.includes({ owner: {}, assignee: {}, subject: {}, topic: {} }).first())!;
    expectTypeOf(task.toJSON().owner).toEqualTypeOf<Model.Serialized<Owner>>();
    expectTypeOf(task.toJSON().assignee).toEqualTypeOf<Model.Serialized<Owner> | null>();
    expectTypeOf(task.toJSON().subject).toEqualTypeOf<Model.Serialized<Owner> | Model.Serialized<Badge>>();
    expectTypeOf(task.toJSON().topic).toEqualTypeOf<Model.Serialized<Owner> | Model.Serialized<Badge> | null>();
    expectTypeOf<Model.Serialized<Owner, { badge: {} }>["badge"]>().toEqualTypeOf<Model.Serialized<Badge>>();
  });

  test("hasOne.required takes the has-side options", () => {
    class Pair extends Model.define("Pair", "pairs", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    })
      .associations(
        (Base) =>
          class extends Base {
            left = Association.hasOne.required(Half, { inverse: (h) => h.pair });
            // @ts-expect-error it names its inverse, as hasOne does
            wrong = Association.hasOne.required(Half);
          },
      )
      .base() {}
    class Half extends Model.define("Half", "halves", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      pairId: Column.Int32.pipe(Column.foreignKey(() => Pair)),
    })
      .associations(
        (Base) =>
          class extends Base {
            pair = Association.belongsTo(Pair);
          },
      )
      .base() {}
    void Pair;
    void Half;
  });
});
