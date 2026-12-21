import { Context, Effect, Schema } from "effect";
import { afterEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Preload from "../../src/model/Preload.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";
import Adapter from "../../src/query/Adapter.js";
import Failure from "../../src/query/Failure.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { Charge, PaymentMethod, User, seed } from "../helpers/models.js";
import { codeSplit } from "../helpers/codeSplit.js";
import { configureAdapter, layerOf } from "../helpers/registry.js";

describe("Orm.Adapter service", () => {
  afterEach(() => Orm.configure({ adapter: undefined, context: undefined }));

  test("yield* Orm.Adapter yields the provided adapter", async () => {
    const adapter = new FakeAdapter(seed());
    const program = Effect.gen(function* () {
      return yield* Orm.Adapter;
    });
    const seen = await Effect.runPromise(
      program.pipe(Effect.provide(layerOf(adapter))),
    );
    expect(seen).toBe(adapter);
  });

  test("the edge context carries the configured adapter and nothing else when unconfigured", () => {
    expect(Context.getOption(Orm.edgeContext(), Orm.Adapter)._tag).toBe("None");
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    expect(Context.get(Orm.edgeContext(), Orm.Adapter)).toBe(adapter);
  });

  test("configure({ context }) merges under the adapter", () => {
    class Tracer extends Context.Service<Tracer, { name: string }>()("test/Tracer") {}
    Orm.configure({ context: Context.make(Tracer, { name: "t" }) });
    expect(Context.get(Orm.edgeContext(), Tracer).name).toBe("t");
  });
});

describe("core failures", () => {
  test("a DecodeFailed with a structured cause crosses the wire intact", () => {
    const failure = new Orm.DecodeFailed({
      model: "Note",
      cause: new Orm.DecodeFailed.UnknownPolymorphicType({
        model: "Note",
        key: "subject",
        type: "Ghost",
        declared: ["User", "PaymentMethod"],
      }),
    });
    expect(failure.message).toBe(
      'A Note row failed to decode: Unknown polymorphic type "Ghost" for "subject" on Note; ' +
        "declared targets are [User, PaymentMethod].",
    );
    const encoded = Schema.encodeUnknownSync(Orm.DecodeFailed)(failure);
    const decoded = Schema.decodeUnknownSync(Orm.DecodeFailed)(JSON.parse(JSON.stringify(encoded)));
    expect(decoded).toBeInstanceOf(Orm.DecodeFailed);
    expect(decoded.cause).toBeInstanceOf(Orm.DecodeFailed.UnknownPolymorphicType);
    expect(decoded.cause).toMatchObject({ type: "Ghost", declared: ["User", "PaymentMethod"] });
    const malformed = new Orm.DecodeFailed.MalformedPolymorphicRef({ column: "subject_ref", layout: "json", value: "not json" });
    expect(malformed.message).toBe('Malformed polymorphic reference "not json" in column "subject_ref" (json layout).');
    const unreadable = new Orm.DecodeFailed.UnreadablePolymorphicId({ idKind: "bigint", layout: "json", id: "12x" });
    expect(unreadable.message).toBe(
      'Polymorphic reference id "12x" cannot be read as a bigint under the json layout; ' +
        "a bigint id is written as its decimal string.",
    );
  });

  test("QueryFailed and DecodeFailed are tagged, yieldable errors", async () => {
    const q = new Orm.QueryFailed({ cause: new Error("x") });
    expect(q._tag).toBe("QueryFailed");
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        return yield* q;
      }),
    );
    expect(exit._tag).toBe("Failure");
    const d = new Orm.DecodeFailed({ model: "User", cause: new Error("bad") });
    expect(d.message).toContain("User");
  });

  test("decoding wraps SchemaError only; other throws stay defects", async () => {
    const schema = Schema.Struct({ n: Schema.Number });
    const decode = Schema.decodeUnknownSync(schema);
    const failed = await Effect.runPromiseExit(Failure.decoding("User", () => decode({ n: "no" })));
    expect(failed._tag).toBe("Failure");
    const bug = new Error("bug");
    await expect(
      Effect.runPromise(
        Failure.decoding("User", () => {
          throw bug;
        }),
      ),
    ).rejects.toBe(bug);
  });
});

describe("Adapter.Base.transaction", () => {
  class Effectful extends Adapter.Base<string> {
    readonly capabilities = { jsonEquality: true } as const;
    readonly log: string[] = [];
    failCommit: Error | undefined;
    failRollback: Error | undefined;
    select = async () => [];
    count = async () => 0;
    insert = async () => 0;
    update = async () => 0;
    delete = async () => 0;
    classifyError(error: unknown) {
      return new Orm.QueryFailed({ cause: error });
    }
    override begin() {
      return Effect.sync(() => {
        this.log.push("begin");
        return {
          adapter: this,
          commit: () =>
            Effect.suspend(() => {
              this.log.push("commit");
              return this.failCommit ? Effect.die(this.failCommit) : Effect.void;
            }),
          rollback: () =>
            Effect.suspend(() => {
              this.log.push("rollback");
              return this.failRollback ? Effect.die(this.failRollback) : Effect.void;
            }),
        };
      });
    }
  }

  test("derives the callback form from an Effect-returning begin", async () => {
    const adapter = new Effectful();
    const seen = await adapter.transaction(async (tx) => tx);
    expect(seen).toBe(adapter);
    expect(adapter.log).toEqual(["begin", "commit"]);
    await expect(
      adapter.transaction(async () => {
        throw new Error("body");
      }),
    ).rejects.toThrow("body");
    expect(adapter.log).toEqual(["begin", "commit", "begin", "rollback"]);
  });

  test("a failing commit is the error the caller sees; a failing rollback never masks the body's error", async () => {
    const adapter = new Effectful();
    adapter.failCommit = new Error("could not serialize");
    await expect(adapter.transaction(async () => 1)).rejects.toThrow("could not serialize");
    adapter.failCommit = undefined;
    adapter.failRollback = new Error("already closed");
    await expect(
      adapter.transaction(async () => {
        throw new Error("body");
      }),
    ).rejects.toThrow("body");
  });
});

describe("the transaction guard", () => {
  afterEach(() => Orm.configure({ adapter: undefined }));

  test("forwards per-call options and checks group after completion", async () => {
    const adapter = new FakeAdapter(seed());
    let received: AbortSignal | undefined;
    const select = adapter.select.bind(adapter);
    adapter.select = async (query: Query.Select, options?: Adapter.Options) => {
      received = options?.signal;
      return select(query);
    };
    configureAdapter(adapter);
    const controller = new AbortController();
    const query: Query.Select = {
      type: "select",
      model: "User",
      table: "users",
      conditions: [],
      order: [],
      includes: [],
    };
    const leaked = await Orm.transaction(async (tx) => {
      await (tx as Adapter).select(query, { signal: controller.signal });
      return tx;
    });
    expect(received).toBe(controller.signal);
    expect(() =>
      leaked.group!({ type: "group", model: "User", table: "users", conditions: [], keys: [], aggregates: {}, having: [] } as any),
    ).toThrow(/transaction has completed/);
  });
});

describe("terminals as EffectPromise", () => {
  afterEach(() => {
    Orm.configure({ adapter: undefined });
  });

  test("yield* on a terminal under a provided adapter", async () => {
    const adapter = new FakeAdapter(seed());
    const program = Effect.gen(function* () {
      const admins = yield* User.admins().all();
      const n = yield* User.count();
      return [admins.length, n] as const;
    });
    const [admins, n] = await Effect.runPromise(program.pipe(Effect.provide(layerOf(adapter))));
    expect(admins).toBeGreaterThan(0);
    expect(n).toBe(adapter.tables.users!.length);
  });

  test("a terminal is lazy and re-runs per consumption", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const pending = User.all();
    expect(adapter.selects()).toHaveLength(0);
    await pending;
    await pending;
    expect(adapter.selects()).toHaveLength(2);
  });

  test(".on(adapter) runs with nothing configured; an unbound terminal dies at consumption", async () => {
    const adapter = new FakeAdapter(seed());
    expect((await User.on(adapter).first())?.id).toBe(1);
    const unbound = User.first();
    await expect(unbound).rejects.toThrow(/Orm\.configure\(\{ adapter \}\)/);
    const exit = await Effect.runPromiseExit(unbound.pipe(Effect.provide(layerOf(adapter))));
    expect(exit._tag).toBe("Success");
  });

  test("a rejecting adapter fails the terminal with QueryFailed, catchable by tag", async () => {
    const adapter = new FakeAdapter(seed());
    adapter.select = async () => {
      throw new Error("down");
    };
    // The registered type is the kysely adapter (SqlError), while the fake
    // classifies into QueryFailed: the suite's deliberate type/runtime
    // split, so the catch is structural here.
    const program = User.all().pipe(
      Effect.catch((e: { readonly _tag: string; readonly cause?: unknown }) =>
        Effect.succeed(`caught:${e._tag}:${(e.cause as Error).message}`),
      ),
      Effect.provide(layerOf(adapter)),
    );
    expect(await Effect.runPromise(program)).toBe("caught:QueryFailed:down");
    configureAdapter(adapter);
    await expect(User.all()).rejects.toMatchObject({ _tag: "QueryFailed" });
  });

  test("a row that fails its schema fails with DecodeFailed", async () => {
    const adapter = new FakeAdapter({
      ...seed(),
      users: [{ id: "not-a-number", email: "x", role: "admin" }],
    });
    configureAdapter(adapter);
    await expect(User.all()).rejects.toMatchObject({ _tag: "DecodeFailed", model: "User" });
  });

  test("updateAll and deleteAll are EffectPromises too", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const n = await Effect.runPromise(
      PaymentMethod.where({ id: 1 })
        .updateAll({ status: "expired" })
        .pipe(Effect.provide(layerOf(adapter))),
    );
    expect(n).toBe(1);
  });
});

describe("handles", () => {
  afterEach(() => Orm.configure({ adapter: undefined }));

  test("a lazy handle yields in Effect and awaits in promise; the load is cached per record", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const user = (await User.find(1))!;
    // a bare record's member is the union; Array.isArray narrows to the lazy arm
    const handle = user.paymentMethods;
    if (Array.isArray(handle)) throw new Error("not loaded");
    const viaEffect = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* handle;
      }),
    );
    const viaPromise = await user.paymentMethods;
    expect(viaEffect.length).toBe(viaPromise.length);
    // one root select, one lazy load, no third
    expect(adapter.selects()).toHaveLength(2);
  });

  test("a loaded handle is a plain array: no then, spread and for..of work, await returns it", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const user = (await User.includes({ paymentMethods: {} }).find(1))!;
    const loaded = user.paymentMethods;
    expect((loaded as any).then).toBeUndefined();
    expect([...loaded].length).toBeGreaterThan(0);
    expect(await loaded).toBe(loaded);
    expect(Effect.isEffect(loaded)).toBe(false);
  });

  test("a lazy singular handle yields; a loaded one is the record", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const lazy = (await PaymentMethod.find(1))!;
    const handle = lazy.user;
    if (!Effect.isEffect(handle)) throw new Error("not loaded");
    const owner = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* handle;
      }),
    );
    expect(owner.id).toBe(1);
    const loaded = (await PaymentMethod.includes({ user: {} }).find(1))!;
    expect((loaded.user as any).then).toBeUndefined();
    expect(loaded.user.id).toBe(1);
  });

  test("a lazy load whose rows fail to decode fails with DecodeFailed in both views", async () => {
    const adapter = new FakeAdapter({
      ...seed(),
      payment_methods: [{ id: "x", user_id: 1, kind: "card", status: "ok", charges_count: 0 }],
    });
    configureAdapter(adapter);
    const user = (await User.find(1))!;
    await expect(user.paymentMethods).rejects.toMatchObject({
      _tag: "DecodeFailed",
      model: "PaymentMethod",
    });
    const handle = user.paymentMethods;
    if (Array.isArray(handle)) throw new Error("not loaded");
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        return yield* handle;
      }),
    );
    expect(exit._tag).toBe("Failure");
  });

  test("record.include is an EffectPromise", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const user = (await User.find(1))!;
    const more = await Effect.runPromise(user.include({ profile: {} }));
    expect((more.profile as any)?.then).toBeUndefined();
  });

  test("a scope named pipe or asEffect is refused at define", () => {
    expect(() =>
      (Model as any)
        .define("Bad", "bads", { id: Column.Int32 })
        .scope({ pipe: (q: any) => q })
        .base(),
    ).toThrow(/Scope "pipe" on model Bad collides/);
  });
});

describe("aggregates and Association.load", () => {
  afterEach(() => Orm.configure({ adapter: undefined }));

  test("a served count is the bare number; a lazy one is an EffectPromise, cached per record", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const served = (await User.includes({ paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()) }).find(1))!;
    expect(typeof served.paymentMethods.count()).toBe("number");
    const bare = (await User.find(1))!;
    const lazy = bare.paymentMethods.count();
    expect(Effect.isEffect(lazy)).toBe(true);
    expect(await lazy).toBe(served.paymentMethods.count());
    // the honest type is the union; await is uniform, yield* goes through Association.load
    const before = adapter.calls.length;
    await bare.paymentMethods.count();
    await Effect.runPromise(Association.load(bare.paymentMethods.count()));
    expect(adapter.calls.length).toBe(before);
  });

  test("Association.load lifts loaded and lazy values alike", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const loaded = (await User.includes({ paymentMethods: {} }).find(1))!;
    const bare = (await User.find(1))!;
    const [a, b, n] = await Effect.runPromise(
      Effect.gen(function* () {
        const a = yield* Association.load(loaded.paymentMethods);
        const b = yield* Association.load(bare.paymentMethods);
        const n = yield* Association.load(bare.paymentMethods.count());
        return [a.length, b.length, n] as const;
      }),
    );
    expect(a).toBe(b);
    expect(n).toBe(a);
  });
});

describe("gate 2 regressions", () => {
  afterEach(() => Orm.configure({ adapter: undefined }));

  class Author extends Model.define("GateAuthor", "gate_authors", {
    id: Column.Int32,
  })
    .associations(
      (Base) =>
        class extends Base {
          books = Association.hasMany(codeSplit(Book), { inverse: (b) => b.author });
        },
    )
    .base() {}
  class Book extends Model.define("GateBook", "gate_books", {
    id: Column.Int32,
    authorId: Column.Int32,
  })
    .associations(
      (Base) =>
        class extends Base {
          author = Association.belongsTo(codeSplit(Author));
        },
    )
    .base() {}
  const library = () =>
    new FakeAdapter({
      gate_authors: [{ id: 1 }],
      gate_books: [
        { id: 1, author_id: 1 },
        { id: 2, author_id: 1 },
      ],
    });

  test("a lazy handle whose code-split target is still in flight yields its rows, never a scope chain", async () => {
    const local = library();
    const author = (await Author.on(local).find(1))!;
    const handle = author.books;
    if (Array.isArray(handle)) throw new Error("not loaded");
    const rows = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* handle;
      }),
    );
    expect(rows.map((b) => b.id)).toEqual([1, 2]);
    const exit = await Effect.runPromiseExit(handle);
    expect(exit._tag).toBe("Success");
  });

  test("an aggregate on an in-flight target is memoized per returned value", async () => {
    // fresh classes: the target must still be unresolved when the verb is called
    class Writer extends Model.define("GateWriter", "gate_authors", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            books = Association.hasMany(codeSplit(Novel), { inverse: (n) => n.author });
          },
      )
      .base() {}
    class Novel extends Model.define("GateNovel", "gate_books", {
      id: Column.Int32,
      authorId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            author = Association.belongsTo(codeSplit(Writer));
          },
      )
      .base() {}
    const local = library();
    const author = (await Writer.on(local).find(1))!;
    const pending = author.books.count();
    expect(await pending).toBe(2);
    expect(await pending).toBe(2);
    expect(local.calls.filter((c) => c.method === "count")).toHaveLength(1);
  });

  test("DecodeFailed names the model whose row failed, nested rows included", async () => {
    const adapter = new FakeAdapter({
      ...seed(),
      payment_methods: [{ id: "x", user_id: 1, kind: "card", status: "ok", charges_count: 0 }],
    });
    configureAdapter(adapter);
    await expect(User.includes({ paymentMethods: {} }).all()).rejects.toMatchObject({
      _tag: "DecodeFailed",
      model: "PaymentMethod",
    });
    const user = (await User.find(1))!;
    await expect(user.include({ paymentMethods: {} })).rejects.toMatchObject({
      _tag: "DecodeFailed",
      model: "PaymentMethod",
    });
  });

  test("whole-relation aggregate picks are validated at the call, not at consumption", () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    expect(() => User.sum("nope" as any)).toThrow();
  });
});

describe("transactions", () => {
  afterEach(() => Orm.configure({ adapter: undefined }));

  test("Effect form: the body sees the transaction adapter; success commits, failure rolls back", async () => {
    const adapter = new FakeAdapter(seed());
    const program = Orm.transaction(
      Effect.gen(function* () {
        const tx = yield* Orm.Adapter;
        expect(Object.getPrototypeOf(tx)).toBe(adapter);
        return yield* User.count();
      }),
    );
    const n = await Effect.runPromise(program.pipe(Effect.provide(layerOf(adapter))));
    expect(n).toBe(adapter.tables.users!.length);
    expect(adapter.calls.map((c) => c.method)).toContain("commit");
    const failing = Orm.transaction(Effect.fail(new Error("boom")));
    const exit = await Effect.runPromiseExit(failing.pipe(Effect.provide(layerOf(adapter))));
    expect(exit._tag).toBe("Failure");
    expect(adapter.calls.map((c) => c.method)).toContain("rollback");
  });

  test("interruption rolls back", async () => {
    const adapter = new FakeAdapter(seed());
    const slow = Orm.transaction(Effect.sleep("5 seconds"));
    const exit = await Effect.runPromiseExit(
      slow.pipe(Effect.timeout("20 millis"), Effect.provide(layerOf(adapter))),
    );
    expect(exit._tag).toBe("Failure");
    expect(adapter.calls.map((c) => c.method)).toContain("rollback");
  });

  test("a failing commit rejects with the classified failure, rolls back, and closes the guard", async () => {
    const adapter = new FakeAdapter(seed());
    adapter.failCommit = new Error("could not serialize");
    configureAdapter(adapter);
    let leaked: Orm.DefaultAdapter | undefined;
    await expect(
      Orm.transaction(async (tx) => {
        leaked = tx;
        return User.on(tx).find(1);
      }),
    ).rejects.toMatchObject({ _tag: "QueryFailed" });
    // the transaction's own cleanup ran after the failed commit (what
    // releases a driver's connection), and the guard is closed
    expect(adapter.calls.map((c) => c.method).slice(-2)).toEqual(["commit", "rollback"]);
    expect(() => (leaked as Adapter).select({} as any)).toThrow(/transaction has completed/);
    // the derived promise door does the same
    adapter.failCommit = new Error("again");
    adapter.calls = [];
    await expect(adapter.transaction(async () => 1)).rejects.toThrow("again");
    expect(adapter.calls.map((c) => c.method)).toEqual(["begin", "commit", "rollback"]);
  });

  test("unconfigured, the promise form dies with the configure hint", async () => {
    await expect(Orm.transaction(async () => 1)).rejects.toThrow(/Orm\.configure\(\{ adapter \}\)/);
  });

  test("a completed transaction's begin and transaction doors are defects, never classified", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const leaked = await Orm.transaction(async (tx) => tx);
    expect(() => leaked.begin!()).toThrow(/transaction has completed/);
    expect(() => leaked.transaction!(async () => 1)).toThrow(/transaction has completed/);
    const program = Orm.transaction(Effect.void).pipe(
      Effect.catch(() => Effect.succeed("caught")),
      Effect.provideService(Orm.Adapter, leaked),
    );
    await expect(Effect.runPromise(program)).rejects.toThrow(/transaction has completed/);
  });

  test("the promise overload keeps typed failures in E and plain throws as defects", async () => {
    const adapter = new FakeAdapter(seed());
    adapter.select = async () => {
      throw new Error("down");
    };
    const typed = Orm.transaction(async (tx) => User.on(tx).all()).pipe(
      Effect.catch((e: { readonly _tag: string }) => Effect.succeed(`caught:${e._tag}`)),
      Effect.provide(layerOf(adapter)),
    );
    expect(await Effect.runPromise(typed)).toBe("caught:QueryFailed");
    const plain = Orm.transaction(async () => {
      throw new Error("boom");
    }).pipe(
      Effect.catch(() => Effect.succeed("caught")),
      Effect.provide(layerOf(adapter)),
    );
    await expect(Effect.runPromise(plain)).rejects.toThrow("boom");
  });

  test("nested Orm.transaction joins in the Effect view; tx.transaction and tx.begin join in the promise view", async () => {
    const adapter = new FakeAdapter(seed());
    const program = Orm.transaction(
      Effect.gen(function* () {
        const outer = yield* Orm.Adapter;
        const inner = yield* Orm.transaction(
          Effect.gen(function* () {
            return yield* Orm.Adapter;
          }),
        );
        expect(inner).toBe(outer);
      }),
    );
    await Effect.runPromise(program.pipe(Effect.provide(layerOf(adapter))));
    expect(adapter.calls.filter((c) => c.method === "begin")).toHaveLength(1);
    configureAdapter(adapter);
    await Orm.transaction(async (tx) => {
      await tx.transaction!(async (nested) => {
        expect(nested).toBe(tx);
      });
      const joined = await Adapter.settle(tx.begin!());
      expect(joined.adapter).toBe(tx);
    });
    expect(adapter.calls.filter((c) => c.method === "begin")).toHaveLength(2);
  });

  test("the promise overload keeps its shape and the after-completion refusal", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const leaked = await Orm.transaction(async (tx) => (await User.on(tx).find(1))!);
    await expect(leaked.profile).rejects.toThrow(/transaction has completed/);
  });
});

describe("final review regressions", () => {
  afterEach(() => Orm.configure({ adapter: undefined }));

  test("a rollback failure never masks the body's error, in either form and either door", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    adapter.failRollback = new Error("closed");
    await expect(
      Orm.transaction(async () => {
        throw new Error("body");
      }),
    ).rejects.toThrow("body");
    adapter.failRollback = new Error("closed");
    await expect(
      Effect.runPromise(Orm.transaction(Effect.fail(new Error("boom"))).pipe(Effect.provide(layerOf(adapter)))),
    ).rejects.toThrow("boom");
    adapter.failRollback = new Error("closed");
    await expect(
      adapter.transaction(async () => {
        throw new Error("direct");
      }),
    ).rejects.toThrow("direct");
  });

  test("DecodeFailed names the nested row's model for a nested aggregate value too", async () => {
    const adapter = new FakeAdapter(seed());
    const select = adapter.select.bind(adapter);
    adapter.select = async (query: Query.Select) => {
      const rows = await select(query);
      // corrupt every aggregate alias on the nested payment method rows
      return rows.map((row) => ({
        ...row,
        paymentMethods: ((row.paymentMethods as any[]) ?? []).map((pm) =>
          Object.fromEntries(
            Object.entries(pm).map(([k, v]) => [k, k.startsWith("$") ? "nope" : v]),
          ),
        ),
      }));
    };
    configureAdapter(adapter);
    await expect(
      User.includes({
        paymentMethods: { charges: Preload.aggregate(Charge, (c) => c.sum((x) => x.amount)) },
      }).all(),
    ).rejects.toMatchObject({ _tag: "DecodeFailed", model: "PaymentMethod" });
  });
});
