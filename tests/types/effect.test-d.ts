import { Effect } from "effect";
import { SqlError } from "effect/sql";
import { describe, expectTypeOf, test } from "vitest";
import Adapter from "../../src/query/Adapter.js";
import Orm from "../../src/Orm.js";
import type Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Preload from "../../src/model/Preload.js";
import { PaymentMethod, User } from "../helpers/models.js";

describe("adapter failure typing", () => {
  test("an adapter without the phantom types QueryFailed", () => {
    expectTypeOf<Adapter.FailureOf<Adapter>>().toEqualTypeOf<Orm.QueryFailed>();
  });

  test("the phantom is read off a declaring adapter", () => {
    class Mine extends Error {
      readonly _tag = "Mine";
    }
    type Declaring = Adapter & { readonly [Adapter.failureType]?: Mine };
    expectTypeOf<Adapter.FailureOf<Declaring>>().toEqualTypeOf<Mine>();
  });

  test("Outcome admits a promise or an effect of the declared failure", () => {
    const p: Adapter.Outcome<number, Orm.QueryFailed> = Promise.resolve(1);
    const e: Adapter.Outcome<number, Orm.QueryFailed> = Effect.succeed(1);
    void p;
    void e;
    // @ts-expect-error a foreign failure is refused
    const bad: Adapter.Outcome<number, Orm.QueryFailed> = Effect.fail(new Error("x"));
    void bad;
  });
});

describe("terminal types", () => {
  test("reads carry ReadError, writes WriteError, R is the adapter service", () => {
    expectTypeOf(User.all()).toEqualTypeOf<
      Orm.EffectPromise<Model.RecordType<User>[], Orm.ReadError>
    >();
    expectTypeOf(User.count()).toEqualTypeOf<Orm.EffectPromise<number, Orm.Failure>>();
    expectTypeOf(User.exists()).toEqualTypeOf<Orm.EffectPromise<boolean, Orm.Failure>>();
    expectTypeOf(User.where({ id: 1 }).deleteAll()).toEqualTypeOf<
      Orm.EffectPromise<number, Orm.WriteError>
    >();
    expectTypeOf(PaymentMethod.sum((pm) => pm.chargesCount)).toEqualTypeOf<
      Orm.EffectPromise<number | null, Orm.ReadError>
    >();
  });

  test("the registered kysely adapter declares SqlError, so Failure is SqlError", () => {
    expectTypeOf<Orm.Failure>().toEqualTypeOf<SqlError.SqlError>();
    expectTypeOf<Orm.ReadError>().toEqualTypeOf<SqlError.SqlError | Orm.DecodeFailed>();
  });

  test("await and yield* both type", async () => {
    const rows: Model.RecordType<User>[] = await User.all();
    void rows;
    const program = Effect.gen(function* () {
      const first = yield* User.first();
      return first?.email;
    });
    // the column's own value type (text columns carry the kind brand)
    expectTypeOf(program).toEqualTypeOf<
      Effect.Effect<Model.RecordType<User>["email"] | undefined, Orm.ReadError, Orm.Adapter>
    >();
  });
});

describe("handle types", () => {
  test("loaded is the plain array; unloaded is the union; yield* only on the lazy arm", async () => {
    const loaded = (await User.includes({ paymentMethods: {} }).find(1))!;
    expectTypeOf(loaded.paymentMethods).toMatchTypeOf<Model.RecordType<PaymentMethod>[]>();
    const bare = (await User.find(1))!;
    expectTypeOf(bare.paymentMethods).toMatchTypeOf<
      | Model.RecordType<PaymentMethod>[]
      | Orm.EffectPromise<Model.RecordType<PaymentMethod>[], Orm.ReadError, never>
    >();
    // a more-preloaded record is assignable to a less-preloaded one
    const widened: Model.RecordType<User> = loaded;
    void widened;
    // a maybe-loaded union does not yield; narrow (Array.isArray) or lift it
    // @ts-expect-error the generator yields the array's elements too
    const ok = Effect.gen(function* () {
      return yield* bare.paymentMethods;
    });
    void ok;
  });
});

describe("aggregate and load types", () => {
  test("served verbs are bare values, unserved are lazy", async () => {
    const served = (await User.includes({ paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()) }).find(1))!;
    expectTypeOf(served.paymentMethods.count()).toEqualTypeOf<number>();
    const bare = (await User.find(1))!;
    expectTypeOf(bare.paymentMethods.count()).toEqualTypeOf<
      number | Orm.EffectPromise<number, Orm.ReadError, never>
    >();
  });

  test("Association.load yields the value type from either arm", async () => {
    const bare = (await User.find(1))!;
    const program = Effect.gen(function* () {
      return yield* Association.load(bare.paymentMethods);
    });
    expectTypeOf(program).toMatchTypeOf<
      Effect.Effect<Model.RecordType<PaymentMethod>[], Orm.ReadError, never>
    >();
  });
});
