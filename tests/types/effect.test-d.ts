import { Context, Effect, type Stream } from "effect";
import { SqlError } from "effect/sql";
import { describe, expectTypeOf, test } from "vitest";
import Adapter from "../../src/query/Adapter.js";
import Orm from "../../src/Orm.js";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Association from "../../src/model/Association.js";
import Preload from "../../src/model/Preload.js";
import { Charge, PaymentMethod, Profile, User } from "../helpers/models.js";

describe("adapter failure typing", () => {
  test("an adapter without the phantom types QueryFailed", () => {
    expectTypeOf<Adapter.FailureOf<Adapter>>().toEqualTypeOf<Orm.QueryFailed>();
  });

  test("the phantom is read off a declaring adapter", () => {
    class Mine extends Error {
      readonly _tag = "Mine";
    }
    type Declaring = Adapter & { readonly [Adapter.failureType]: Mine };
    expectTypeOf<Adapter.FailureOf<Declaring>>().toEqualTypeOf<Mine>();
  });

  test("a phantom declared optional is refused, never silently undeclared", () => {
    class Mine extends Error {
      readonly _tag = "Mine";
    }
    type Optional = Adapter & { readonly [Adapter.failureType]?: Mine };
    expectTypeOf<Adapter.FailureOf<Optional>>().toEqualTypeOf<
      Orm.TypeError<"declare the failure phantom as a required member: `declare readonly [Adapter.failureType]: F`">
    >();
    type OptionalQuery = Adapter & { readonly [Adapter.queryTypes]?: { users: { model: 1 } } };
    expectTypeOf<Adapter.QueryOf<OptionalQuery, "users">>().toEqualTypeOf<
      Orm.TypeError<"declare the native query phantom as a required member: `declare readonly [Adapter.queryTypes]: MyQueryTypes`">
    >();
    expectTypeOf<Adapter.NativeTables<OptionalQuery>>().toEqualTypeOf<string>();
  });

  test("an adapter's native types are an interface applied to a table name", () => {
    // a named type per member: TypeScript allows `this` in an interface's own
    // members, not inside an object type nested in one
    type Finder<T> = { readonly find: (id: number) => T };
    type Runner<T> = { readonly run: () => T };
    interface MyQueryTypes extends Adapter.QueryTypes {
      readonly tables: "users" | "notes";
      readonly model: Finder<this["table"]>;
      readonly relation: Runner<this["table"]>;
    }
    type Mine = Adapter & { readonly [Adapter.queryTypes]: MyQueryTypes };
    expectTypeOf<ReturnType<Adapter.QueryOf<Mine, "users">["find"]>>().toEqualTypeOf<"users">();
    expectTypeOf<ReturnType<Adapter.QueryMember<Mine, "notes", "relation">["run"]>>().toEqualTypeOf<"notes">();
    expectTypeOf<Adapter.NativeTables<Mine>>().toEqualTypeOf<"users" | "notes">();
    // no `native` member: the refusal names what is missing
    expectTypeOf<Adapter.NativeOf<Mine, "users">>().toHaveProperty(
      "the registered adapter declares no forwarded native predicate type (queryTypes `native` entry) for this table",
    );
    // the map by table this replaced is refused by name
    type ByTable = Adapter & { readonly [Adapter.queryTypes]: { users: { model: 1 } } };
    expectTypeOf<Adapter.QueryOf<ByTable, "users">>().toEqualTypeOf<
      Orm.TypeError<'declare `Adapter.queryTypes` as an interface extending Adapter.QueryTypes, whose members read the table as this["table"]'>
    >();
  });

  test("an any registration reads as undeclared, never as the structural base", () => {
    // the unregistered arm is a required-key miss, not the weak-type rule, so
    // `any` cannot widen the failure type to `{ _tag: string }`
    expectTypeOf<Adapter.FailureOf<any>>().toEqualTypeOf<Orm.QueryFailed>();
    expectTypeOf<Adapter.NativeTables<any>>().toEqualTypeOf<string>();
    expectTypeOf<keyof Adapter.QueryOf<any, "users">>().toEqualTypeOf<
      keyof Adapter.QueryOf<Adapter, "users">
    >();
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

describe("adapter routing", () => {
  test("explicit .on(adapter) is the one route beside the service; no per-model override exists", () => {
    // @ts-expect-error the mutable per-model override was deleted; declare a model's
    // own adapter service instead (effect.md §11), or route with .on(adapter)
    User.adapter = undefined;
    expectTypeOf<"adapter" extends keyof typeof User ? true : false>().toEqualTypeOf<false>();
  });
});

describe("terminal types", () => {
  test("reads carry ReadError, writes WriteError, R is the adapter service", () => {
    expectTypeOf(User.all()).toEqualTypeOf<
      Orm.EffectPromise<Model.RecordType.Strict<User>[], Orm.ReadError>
    >();
    expectTypeOf(User.count()).toEqualTypeOf<Orm.EffectPromise<number, Orm.Failure>>();
    expectTypeOf(User.exists()).toEqualTypeOf<Orm.EffectPromise<boolean, Orm.Failure>>();
    // the terminals stay precise (writes.md §8): deleteAll is the adapter's
    // failure alone, updateAll adds the encoding failure
    expectTypeOf(User.where({ id: 1 }).deleteAll()).toEqualTypeOf<
      Orm.EffectPromise<number, Orm.Failure>
    >();
    expectTypeOf(User.where({ id: 1 }).updateAll({ role: "admin" })).toEqualTypeOf<
      Orm.EffectPromise<number, Orm.Failure | Orm.ValidationFailed>
    >();
    expectTypeOf(User.updateAll({ role: "admin" })).toEqualTypeOf<
      Orm.EffectPromise<number, Orm.Failure | Orm.ValidationFailed>
    >();
    // the wide alias accepts every write verb's inferred E in an annotation
    const widened: Orm.EffectPromise<number, Orm.WriteError> = User.updateAll({ role: "admin" });
    const widenedDelete: Orm.EffectPromise<number, Orm.WriteError> = User.deleteAll();
    void widened;
    void widenedDelete;
    expectTypeOf<Orm.WriteError>().toEqualTypeOf<
      Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | Orm.StaleRecord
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
    const rows: Model.RecordType.Strict<User>[] = await User.all();
    void rows;
    const program = Effect.gen(function* () {
      const first = yield* User.first();
      return first?.email;
    });
    // the column's own value type (text columns carry the kind brand)
    expectTypeOf(program).toEqualTypeOf<
      Effect.Effect<Model.RecordType.Strict<User>["email"] | undefined, Orm.ReadError, Orm.Adapter>
    >();
  });
});

describe("handle types", () => {
  test("a query result is precise: loaded is the plain array, unloaded is the dual, and yield* works on it", async () => {
    const loaded = (await User.includes({ paymentMethods: {} }).find(1))!;
    expectTypeOf(loaded.paymentMethods).toMatchTypeOf<Model.RecordType.Strict<PaymentMethod>[]>();
    const bare = (await User.find(1))!;
    // awaiting the unloaded member yields exactly the array
    expectTypeOf(await bare.paymentMethods).toEqualTypeOf<Model.RecordType.Strict<PaymentMethod>[]>();
    // and so does yield*, with the record's own E and R
    const program = Effect.gen(function* () {
      return yield* bare.paymentMethods;
    });
    expectTypeOf(program).toEqualTypeOf<
      Effect.Effect<Model.RecordType.Strict<PaymentMethod>[], Orm.ReadError, never>
    >();
    const method = (await PaymentMethod.find(1))!;
    const owner = Effect.gen(function* () {
      return yield* method.user;
    });
    expectTypeOf(owner).toEqualTypeOf<Effect.Effect<Model.RecordType.Strict<User>, Orm.ReadError, never>>();
    // a loaded member is the plain value: not an Effect, so yield* refuses it
    // @ts-expect-error a loaded array has no Effect iterator
    const refused = Effect.gen(function* () {
      return yield* loaded.paymentMethods;
    });
    void refused;
    // nested unserved members are precise too (the mode rides every level)
    const deep = (await User.includes({ paymentMethods: {} }).find(1))!;
    expectTypeOf(await deep.paymentMethods[0]!.charges).toEqualTypeOf<
      Model.RecordType.Strict<Charge>[]
    >();
  });

  test("Model.is narrows to the accepting form, so a union of states narrows honestly", async () => {
    const either = (await User.find(1))! as Model.RecordType<User> | Model.RecordType<PaymentMethod>;
    if (Model.is(either, User)) {
      expectTypeOf(either).toEqualTypeOf<Model.RecordType<User>>();
    } else {
      expectTypeOf(either).toEqualTypeOf<Model.RecordType<PaymentMethod>>();
    }
  });

  test("Model.RecordType.Strict is what a query returns: exactly I loaded, the rest the dual", async () => {
    const bare = (await User.find(1))!;
    expectTypeOf(bare).toEqualTypeOf<Model.RecordType.Strict<User>>();
    const loaded = (await User.includes({ paymentMethods: {} }).find(1))!;
    // (the include tree is inferred `const`, hence readonly)
    expectTypeOf(loaded).toEqualTypeOf<
      Model.RecordType.Strict<User, { readonly paymentMethods: {} }>
    >();
    // a strict parameter yields its unloaded members directly
    const load = (user: Model.RecordType.Strict<User>) =>
      Effect.gen(function* () {
        return yield* user.paymentMethods;
      });
    expectTypeOf(load(bare)).toEqualTypeOf<
      Effect.Effect<Model.RecordType.Strict<PaymentMethod>[], Orm.ReadError, never>
    >();
    // ...and refuses a more-loaded record: that is what the accepting form is for
    // @ts-expect-error a loaded record is not the strict bare result
    load(loaded);
  });

  test("Model.RecordType is the accepting form: a record in any state at or above the demand", async () => {
    const loaded = (await User.includes({ paymentMethods: {} }).find(1))!;
    // every member the demand does not serve is the union
    const accepted: Model.RecordType<User> = loaded;
    void accepted;
    expectTypeOf(accepted.paymentMethods).toMatchTypeOf<
      Model.RecordType<PaymentMethod>[] | Orm.EffectPromise<Model.RecordType<PaymentMethod>[], Orm.ReadError, never>
    >();
    // Preload.Resolved is the same type, derived from a spec
    const viaSpec: Preload.Resolved<typeof User, { paymentMethods: {} }> = loaded;
    void viaSpec;
    // the exact result type is internal: a more-loaded record is not an exact bare one
    // @ts-expect-error a more-loaded record is not an exact bare record
    const exact: Model.RecordType.Strict<User> = loaded;
    void exact;
  });
});

describe("aggregate and load types", () => {
  test("served verbs are bare values, unserved are lazy", async () => {
    const served = (await User.includes({ paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()) }).find(1))!;
    expectTypeOf(served.paymentMethods.count()).toEqualTypeOf<number>();
    const bare = (await User.find(1))!;
    expectTypeOf(bare.paymentMethods.count()).toEqualTypeOf<
      Orm.EffectPromise<number, Orm.ReadError, never>
    >();
    // on the accepting type the verb is the union, which Association.load lifts
    const accepted: Model.RecordType<User> = bare;
    expectTypeOf(accepted.paymentMethods.count()).toEqualTypeOf<
      number | Orm.EffectPromise<number, Orm.ReadError, never>
    >();
  });

  test("Association.load yields the value type from either arm", async () => {
    const bare = (await User.find(1))!;
    const program = Effect.gen(function* () {
      return yield* Association.load(bare.paymentMethods);
    });
    expectTypeOf(program).toMatchTypeOf<
      Effect.Effect<Model.RecordType.Strict<PaymentMethod>[], Orm.ReadError, never>
    >();
  });

  test("a record held by a written type: Strict yields directly, the accepting form lifts (README)", () => {
    // a service holding a query's result with no associations loaded
    class CurrentUser extends Context.Service<CurrentUser, Model.RecordType.Strict<User>>()("test/CurrentUser") {}
    const direct = Effect.gen(function* () {
      const user = yield* CurrentUser;
      return yield* user.profile;
    });
    expectTypeOf(direct).toMatchTypeOf<
      Effect.Effect<Model.RecordType.Strict<Profile> | undefined, Orm.ReadError, CurrentUser>
    >();
    // a helper taking any User record, loaded or not
    const profileOf = (user: Model.RecordType<User>) =>
      Effect.gen(function* () {
        return yield* Association.load(user.profile);
      });
    expectTypeOf(profileOf).returns.toMatchTypeOf<
      Effect.Effect<Model.RecordType<Profile> | undefined, Orm.ReadError, never>
    >();
    const unlifted = (user: Model.RecordType<User>) =>
      Effect.gen(function* () {
        // @ts-expect-error the accepting form's unserved member is the union, not an Effect
        return yield* user.profile;
      });
    void unlifted;
  });
});

describe("afterCommit from application code", () => {
  class Late extends Error {
    readonly _tag = "Late";
  }

  test("only the transaction adapter carries tx.afterCommit", async () => {
    await Orm.transaction(async (tx) => {
      expectTypeOf(tx).toEqualTypeOf<Orm.TransactionAdapter>();
      // the callback receives the registered adapter, not a transaction
      tx.afterCommit((adapter) => {
        expectTypeOf(adapter).toEqualTypeOf<Orm.DefaultAdapter>();
      });
      // still the registered adapter for routing
      void User.on(tx).all();
    });
    expectTypeOf<"afterCommit" extends keyof Orm.DefaultAdapter ? true : false>().toEqualTypeOf<false>();
    // @ts-expect-error the registered adapter is not a transaction
    Orm.adapter().afterCommit(() => {});
  });

  test("an Effect returned to tx.afterCommit must not fail or need services", async () => {
    await Orm.transaction(async (tx) => {
      tx.afterCommit(() => 1);
      tx.afterCommit(async () => {});
      tx.afterCommit(() => Effect.void);
      // @ts-expect-error nothing after the commit could type this failure
      tx.afterCommit(() => Effect.fail(new Late()));
      // @ts-expect-error nothing after the commit could provide the adapter
      tx.afterCommit(() => User.all());
    });
  });

  test("Orm.afterCommit takes an effect that cannot fail and carries its requirements", () => {
    class Mailer extends Context.Service<Mailer, { readonly send: () => void }>()("test/Mailer") {}
    const entry = Orm.afterCommit(
      Effect.gen(function* () {
        (yield* Mailer).send();
      }),
    );
    expectTypeOf(entry).toEqualTypeOf<Orm.EffectPromise<void, never, Mailer | Orm.Adapter>>();
    const program = Orm.transaction(entry);
    expectTypeOf(program).toEqualTypeOf<Effect.Effect<void, Orm.WriteError, Orm.Adapter | Mailer>>();
    // @ts-expect-error like a finalizer, the entry handles its own failures
    void Orm.afterCommit(Effect.fail(new Late()));
  });
});

describe("relation.batches", () => {
  test("a stream of batches and an async iterable, each batch typed as all()'s result", async () => {
    const relation = User.where({ role: "admin" }).includes({ paymentMethods: {} });
    const batches = relation.batches({ size: 100 });
    type Batch = Awaited<ReturnType<typeof relation.all>>;
    expectTypeOf(batches).toEqualTypeOf<Orm.StreamIterable<Batch, Orm.ReadError>>();
    expectTypeOf(batches).toMatchTypeOf<Stream.Stream<Batch, Orm.ReadError, Orm.Adapter>>();
    for await (const batch of batches) {
      expectTypeOf(batch).toEqualTypeOf<Batch>();
      // the include and the narrowing carry through
      expectTypeOf(batch[0]!.role).toEqualTypeOf<Column.Branded<"admin", "text">>();
      expectTypeOf(batch[0]!.paymentMethods).toMatchTypeOf<Model.RecordType.Strict<PaymentMethod>[]>();
    }
    expectTypeOf(User.batches({ size: 100 })).toEqualTypeOf<
      Orm.StreamIterable<Model.RecordType.Strict<User>[], Orm.ReadError>
    >();
  });

  test("the size is required, and projected and grouped relations have no batches", () => {
    // @ts-expect-error size is required
    void User.where({ role: "admin" }).batches({});
    // @ts-expect-error size is required
    void User.batches();
    // @ts-expect-error a projection has no records to batch
    void User.select((u) => ({ id: u.id })).batches({ size: 1 });
    // @ts-expect-error neither has a grouping
    void User.groupBy((u) => u.role).batches({ size: 1 });
  });
});
