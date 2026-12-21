import { describe, expect, test } from "vitest";
import { Effect, Schema } from "effect";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { layerOf } from "../helpers/registry.js";

// Association presence at runtime (writes.md §7): a required member that
// finds no row is database drift, the typed decode failure with a
// structured cause naming the model, the member and the key value, raised
// on the lazy path and the include path alike. A nullable key holding null
// is `undefined`, and a scoped branch never raises: a filter can always
// make a singular absent.

class Owner extends Model.define("Owner", "owners", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        badge = Association.hasOne.required(Badge, { inverse: (b) => b.owner });
        sticker = Association.hasOne(Sticker, { inverse: (s) => s.owner });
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
  ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Owner, Badge]),
  ...Column.PolymorphicRef.columns.nullable({ topicType: "type", topicId: "id" }, () => [Owner, Badge]),
})
  .associations(
    (Base) =>
      class extends Base {
        owner = Association.belongsTo(Owner);
        assignee = Association.belongsTo(Owner);
        subject = Association.belongsTo.polymorphic([Owner, Badge]);
        topic = Association.belongsTo.polymorphic([Owner, Badge]);
      },
  )
  .base() {}

const seeded = () =>
  new FakeAdapter({
    owners: [
      { id: 1, name: "with badge" },
      { id: 2, name: "no badge" },
    ],
    badges: [{ id: 1, owner_id: 1, code: "silver" }],
    stickers: [],
    tasks: [
      { id: 1, owner_id: 1, assignee_id: null, subject_type: "Owner", subject_id: 1, topic_type: null, topic_id: null },
      { id: 2, owner_id: 99, assignee_id: 2, subject_type: "Badge", subject_id: 99, topic_type: "Owner", topic_id: 99 },
    ],
  });

const missing = (model: string, key: string, id: unknown) => ({
  _tag: "DecodeFailed",
  model,
  cause: { _tag: "MissingRequiredAssociation", model, key, id },
});

describe("a required belongsTo whose key finds no row", () => {
  test("fails the lazy load with the structured cause", async () => {
    const task = (await Task.on(seeded()).find(2))!;
    await expect(task.owner).rejects.toMatchObject(missing("Task", "owner", 99));
    await expect(task.owner).rejects.toThrow(/Required association "owner" on Task found no row \(key 99\)/);
  });

  test("fails the include path with the same cause", async () => {
    await expect(Task.on(seeded()).includes({ owner: {} }).find(2)).rejects.toMatchObject(
      missing("Task", "owner", 99),
    );
    // the failure is the typed one, in E: a `.on(adapter)` query needs no service
    const effect = Task.on(seeded()).includes({ owner: {} }).find(2);
    const outcome = await Effect.runPromise(effect.pipe(Effect.flip, Effect.provide(layerOf(seeded()))));
    expect(outcome).toBeInstanceOf(Orm.DecodeFailed);
  });

  test("a nullable key holding null is undefined on both paths", async () => {
    const adapter = seeded();
    const task = (await Task.on(adapter).find(1))!;
    expect(await task.assignee).toBeUndefined();
    const loaded = (await Task.on(adapter).includes({ assignee: {} }).find(1))!;
    expect(loaded.assignee).toBeUndefined();
    // a nullable key pointing at a vanished row is also undefined: nothing
    // declared the row must exist
    const dangling = new FakeAdapter({ ...seeded().tables, owners: [] });
    const orphan = (await Task.on(dangling).find(1))!;
    expect(await orphan.assignee).toBeUndefined();
  });
});

describe("a required polymorphic member whose reference finds no row", () => {
  test("fails on both paths; a nullable pair holding null is undefined", async () => {
    const task = (await Task.on(seeded()).find(2))!;
    await expect(task.subject).rejects.toMatchObject(missing("Task", "subject", 99));
    await expect(Task.on(seeded()).includes({ subject: {} }).find(2)).rejects.toMatchObject(
      missing("Task", "subject", 99),
    );
    const first = (await Task.on(seeded()).find(1))!;
    expect(await first.topic).toBeUndefined();
    const loaded = (await Task.on(seeded()).includes({ topic: {} }).find(1))!;
    expect(loaded.topic).toBeUndefined();
    // a nullable pair pointing at a vanished row stays undefined
    const second = (await Task.on(seeded()).find(2))!;
    expect(await second.topic).toBeUndefined();
  });
});

describe("a required hasOne with no child", () => {
  test("fails on both paths with the owner's id; the optional hasOne is undefined", async () => {
    const owner = (await Owner.on(seeded()).find(2))!;
    await expect(owner.badge).rejects.toMatchObject(missing("Owner", "badge", 2));
    await expect(Owner.on(seeded()).includes({ badge: {} }).find(2)).rejects.toMatchObject(
      missing("Owner", "badge", 2),
    );
    expect(await owner.sticker).toBeUndefined();
    const present = (await Owner.on(seeded()).includes({ badge: {} }).find(1))!;
    expect(present.badge.code).toBe("silver");
  });

  test("a scoped branch never raises: the filter may make the member absent", async () => {
    const adapter = seeded();
    const owner = (await Owner.on(adapter).find(1))!;
    expect(await owner.badge.gold()).toBeUndefined();
    const scoped = (await Owner.on(adapter).includes({ badge: Badge.scopes.gold }).find(1))!;
    expect(scoped.badge.gold()).toBeUndefined();
    // and on the owner with no badge at all
    const none = (await Owner.on(adapter).includes({ badge: Badge.scopes.gold }).find(2))!;
    expect(none.badge.gold()).toBeUndefined();
  });

  test("the declaration reads back through reflection", () => {
    expect(Association.hasOne.required(Badge, { inverse: (b) => b.owner }).required).toBe(true);
    expect(Association.hasOne(Badge, { inverse: (b) => b.owner }).required).toBe(false);
  });
});

describe("the cause crosses the wire", () => {
  test("a DecodeFailed with MissingRequiredAssociation round-trips through its schema", () => {
    const failure = new Orm.DecodeFailed({
      model: "Task",
      cause: new Orm.DecodeFailed.MissingRequiredAssociation({ model: "Task", key: "owner", id: 99 }),
    });
    const json = JSON.parse(JSON.stringify(failure)) as unknown;
    const back = Schema.decodeUnknownSync(Orm.DecodeFailed)(json);
    expect(back.cause).toBeInstanceOf(Orm.DecodeFailed.MissingRequiredAssociation);
    expect(back.message).toMatch(/"owner" on Task/);
  });
});
