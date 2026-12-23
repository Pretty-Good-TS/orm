import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import type Orm from "../../src/Orm.js";
import { User } from "../helpers/models.js";

describe("lock()", () => {
  test("keeps the relation's type, scopes, includes and narrowing included", () => {
    const narrowed = User.where({ role: "admin" }).includes({ profile: {} });
    expectTypeOf(narrowed.lock()).toEqualTypeOf(narrowed);
    expectTypeOf(User.lock().admins()).toEqualTypeOf(User.relation().admins());
    expectTypeOf(User.lock({ skipLocked: true }).first()).toEqualTypeOf(User.first());
  });

  test("the options: one way not to wait at most", () => {
    void User.lock({ mode: "share" });
    void User.lock({ mode: "noKeyUpdate", noWait: true });
    const wait = null as unknown as boolean;
    void User.lock({ skipLocked: wait });
    // @ts-expect-error both at once have no meaning
    void User.lock({ skipLocked: true, noWait: true });
    // @ts-expect-error not a mode
    void User.lock({ mode: "exclusive" });
    // @ts-expect-error not an option
    void User.lock({ timeout: 5 });
    const options: Model.LockOptions = { noWait: true };
    void User.lock(options);
  });

  test("a scope body has no lock: it is conditions only", () => {
    void Model.define("L", "ls", {}).scope({
      // @ts-expect-error a scope moves conditions and nothing else
      held: (q) => q.lock(),
    });
  });

  test("record.lock is a new record holding only its columns, and may find the row gone", () => {
    const user = null as unknown as Model.RecordType.Strict<User, { profile: {} }, { role: "admin" }>;
    expectTypeOf(user.lock()).toEqualTypeOf<
      Orm.EffectPromise<Model.RecordType.Strict<User>, Orm.ReadError | Orm.StaleRecord, never>
    >();
    expectTypeOf(user.lock({ noWait: true })).toEqualTypeOf(user.lock());
    // @ts-expect-error a skipped row would read as a missing one
    void user.lock({ skipLocked: true });
  });

  test("record.on keeps the columns and their narrowing, and loads nothing", () => {
    const user = null as unknown as Model.RecordType.Strict<User, { profile: {} }, { role: "admin" }>;
    const tx = null as unknown as Orm.TransactionAdapter;
    const bound = user.on(tx);
    const same: Model.RecordType.Strict<User, {}, { role: "admin" }> = bound;
    const back: typeof bound = same;
    void back;
    expectTypeOf(bound.role).toExtend<"admin">();
    expectTypeOf(bound.profile).toExtend<PromiseLike<unknown>>();
    // @ts-expect-error the loaded profile is not carried over
    void bound.profile.id;
    expectTypeOf(bound.lock()).toEqualTypeOf(user.lock());
  });

  test("a model's own `on` or `lock` is what the record has", () => {
    class Switch extends Model.define("Switch", "switches", { id: Column.Int32, on: Column.Boolean, lock: Column.String }).base() {}
    const found = null as unknown as Model.RecordType.Strict<Switch>;
    expectTypeOf(found.on).toExtend<boolean>();
    expectTypeOf(found.lock).toExtend<string>();
    class Lamp extends Model.define("Lamp", "lamps", { id: Column.Int32 }).base() {
      on() {
        return "lit";
      }
    }
    const lamp = null as unknown as Model.RecordType.Strict<Lamp>;
    expectTypeOf(lamp.on()).toEqualTypeOf<string>();
    // @ts-expect-error the ORM's on(adapter) is not there
    void lamp.on(null as unknown as Orm.TransactionAdapter);
    expectTypeOf(lamp.lock()).not.toBeAny();
  });

  test("a generic trait static reaches it on its host", () => {
    class Held extends Model.trait({}).base() {
      static held<T extends Model.Trait.With<Held>>(this: T) {
        return this.lock({ skipLocked: true }).first();
      }
    }
    void Held;
  });
});
