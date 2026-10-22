import { Context, Data, Effect, Option, Schema } from "effect";
import { describe, expect, test } from "vitest";
import Adapter from "../../src/query/Adapter.js";
import Orm from "../../src/Orm.js";
import Execute from "../../src/query/Execute.js";
import type Query from "../../src/query/Query.js";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { PaymentMethod, seed } from "../helpers/models.js";

const users: Query.Select = {
  type: "select",
  model: "User",
  table: "users",
  conditions: [],
  order: [],
  includes: [],
};

class Mine extends Error {
  readonly _tag = "Mine";
}

/** A minimal adapter whose methods return what the test says. */
const adapterOf = (select: Adapter["select"]): Adapter => ({
  capabilities: { jsonEquality: true },
  select,
  count: async () => 0,
  insert: async () => 0,
  update: async () => 0,
  delete: async () => 0,
  classifyError: (error) => new Mine(String((error as Error).message)),
});

describe("Execute.lift", () => {
  test("adopts an Effect as-is and classifies a rejection", async () => {
    const ok = await Effect.runPromise(Execute.lift(Effect.succeed(1), () => new Mine("")));
    expect(ok).toBe(1);
    const exit = await Effect.runPromiseExit(
      Execute.lift(Promise.reject(new Error("boom")), (e) => new Mine((e as Error).message)),
    );
    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") expect(String(exit.cause)).toContain("boom");
  });

  test("a tagged rejection is the failure the stack already classified, never classified again", async () => {
    // A promise-style plugin that awaits `next` rethrows the inner
    // statement's failure as a rejection; `lift` recognizes it by the shape
    // every failure has (the Orm.transaction rule) and passes it through.
    let classified = 0;
    const classify = (e: unknown) => {
      classified += 1;
      return new Mine((e as Error).message);
    };
    const inner = new Mine("inner");
    // `inner` as a statement would have emitted it: run it through the
    // Effect lane first, the way an inner statement's failure arrives
    const emittedInner = await Effect.runPromise(Effect.flip(Execute.lift(Effect.fail(inner), classify)));
    expect(await Effect.runPromise(Effect.flip(Execute.lift(Promise.reject(emittedInner), classify)))).toBe(inner);
    // core's own failures are the stack's by class, wherever they were built
    const decode = new Orm.DecodeFailed({ model: "User", cause: new Error("bad") });
    expect(await Effect.runPromise(Effect.flip(Execute.lift(Promise.reject(decode), classify)))).toBe(decode);
    expect(classified).toBe(0);
    // Recognition is by identity, not shape: a tagged error nothing in the
    // stack produced (a plugin's own TaggedError, effect's SchemaError) is
    // raw and classifies like any other throw
    class Timeout extends Data.TaggedError("Timeout")<{}> {}
    const own = await Effect.runPromise(Effect.flip(Execute.lift(Promise.reject(new Timeout()), classify)));
    expect(own).toBeInstanceOf(Mine);
    const schemaError = await Effect.runPromise(Effect.flip(Schema.decodeUnknownEffect(Schema.Number)("no")));
    const third = await Effect.runPromise(Effect.flip(Execute.lift(Promise.reject(schemaError), classify)));
    expect(third).toBeInstanceOf(Mine);
    expect(classified).toBe(2);
    // what the stack itself emitted passes through, whichever lane it came by
    const emitted = await Effect.runPromise(
      Effect.flip(Execute.lift(Effect.fail(new Mine("adopted")), classify)),
    );
    const again = await Effect.runPromise(Effect.flip(Execute.lift(Promise.reject(emitted), classify)));
    expect(again).toBe(emitted);
    expect(classified).toBe(2);
  });
});

describe("Execute.statement", () => {
  test("runs gates first: a correlated condition on an incapable adapter dies before any round trip", async () => {
    let called = 0;
    const adapter = new FakeAdapter(seed(), { capabilities: { correlatedSubqueries: false } });
    adapter.select = async () => {
      called += 1;
      return [];
    };
    const query: Query.Select = {
      ...users,
      conditions: [{ exists: { model: "Profile", table: "profiles", conditions: [] } } as any],
    };
    await expect(Effect.runPromise(Execute.select(adapter, query))).rejects.toThrow(
      /correlatedSubqueries/,
    );
    expect(called).toBe(0);
  });

  test("a rejecting adapter fails with its classified error; an Effect adapter fails with its own", async () => {
    const rejecting = adapterOf(async () => {
      throw new Error("db down");
    });
    const exit = await Effect.runPromiseExit(Execute.select(rejecting, users));
    expect(exit._tag === "Failure" && String(exit.cause)).toContain("db down");
    const effectful = adapterOf(() => Effect.fail(new Mine("typed")));
    const exit2 = await Effect.runPromiseExit(Execute.select(effectful, users));
    expect(exit2._tag === "Failure" && String(exit2.cause)).toContain("typed");
  });

  test("a plugin that throws synchronously is a defect, not swallowed", async () => {
    const bug = new Error("plugin bug");
    const stacked = new FakeAdapter(seed(), {
      plugins: [
        {
          name: "bad",
          execute: () => {
            throw bug;
          },
        },
      ],
    });
    await expect(Effect.runPromise(Execute.select(stacked, users))).rejects.toBe(bug);
  });

  test("a rejected Adapter.Refusal is a defect, never classified", async () => {
    const refusal = new Adapter.Refusal("cannot run this IR");
    const refusing = adapterOf(async () => {
      throw refusal;
    });
    await expect(Effect.runPromise(Execute.select(refusing, users))).rejects.toBe(refusal);
    // and from an async plugin, where a throw is a rejection
    const stacked = new FakeAdapter(seed(), {
      plugins: [
        {
          name: "refuse",
          execute: async () => {
            throw refusal;
          },
        },
      ],
    });
    await expect(Effect.runPromise(Execute.select(stacked, users))).rejects.toBe(refusal);
  });

  test("a missing group method refuses with a Refusal", async () => {
    const adapter = new FakeAdapter(seed(), { capabilities: { group: false } });
    const query = {
      type: "group",
      model: "User",
      table: "users",
      conditions: [],
      keys: [],
      aggregates: {},
      having: [],
    } as any;
    await expect(Effect.runPromise(Execute.group(adapter, query))).rejects.toBeInstanceOf(
      Adapter.Refusal,
    );
  });

  test("next is dual: a promise-style and an effect-style plugin both see it", async () => {
    const log: string[] = [];
    const stacked = new FakeAdapter(seed(), {
      plugins: [
        {
          name: "promise",
          execute: async (request, next) => {
            log.push("p");
            return await next(request);
          },
        },
        {
          name: "effect",
          execute: (request, next) =>
            Effect.gen(function* () {
              log.push("e");
              return yield* next(request);
            }),
        },
      ],
    });
    const rows = await Effect.runPromise(Execute.select(stacked, users));
    expect(rows.length).toBeGreaterThan(0);
    expect(log).toEqual(["p", "e"]);
  });

  test("a promise-style plugin re-entering the stack keeps the fiber's services", async () => {
    class Seen extends Context.Service<Seen, string>()("test/Seen") {}
    let seen: string | undefined;
    const stacked = new FakeAdapter(seed(), {
      plugins: [
        {
          name: "outer",
          execute: (request, next) =>
            Effect.gen(function* () {
              // read as an Option: a plugin's own R stays `never` (the contract)
              seen = Option.getOrUndefined(yield* Effect.serviceOption(Seen));
              return yield* next(request);
            }),
        },
      ],
    });
    const program = Execute.select(stacked, users).pipe(Effect.provideService(Seen, "here"));
    await Effect.runPromise(program);
    expect(seen).toBe("here");
    // and through a promise-style plugin's await of context.run:
    seen = undefined;
    const reentering = new FakeAdapter(seed(), {
      plugins: [
        {
          name: "outer",
          execute: (request, next) =>
            Effect.gen(function* () {
              // read as an Option: a plugin's own R stays `never` (the contract)
              seen = Option.getOrUndefined(yield* Effect.serviceOption(Seen));
              return yield* next(request);
            }),
        },
        {
          name: "promise",
          execute: async (request, next, context) => {
            // one inner round trip through the full stack (what a lowering
            // plugin does), never the same request again (that would recurse)
            if (request.kind === "select") {
              seen = undefined;
              await context.run({ kind: "count", query: request.query });
              expect(seen).toBe("again");
              reentered += 1;
            }
            return await next(request);
          },
        },
      ],
    });
    let reentered = 0;
    await Effect.runPromise(
      Execute.select(reentering, users).pipe(Effect.provideService(Seen, "again")),
    );
    expect(reentered).toBe(1);
    expect(seen).toBe("again");
  });

  test("the fallback QueryFailed carries the cause when the adapter classifies into it", async () => {
    const fake = new FakeAdapter(seed());
    fake.select = async () => {
      throw new Error("nope");
    };
    const exit = await Effect.runPromiseExit(Execute.select(fake, users));
    expect(exit._tag === "Failure" && String(exit.cause)).toContain("QueryFailed");
  });
});

describe("refusals stay defects", () => {
  test("a plugin returning a plain value is a contract defect, not a classified failure", async () => {
    const stacked = new FakeAdapter(seed(), {
      plugins: [{ name: "sync", execute: (() => []) as any }],
    });
    await expect(Effect.runPromise(Execute.select(stacked, users))).rejects.toThrow(
      /promise or an Effect/,
    );
  });

  test("an evaluability refusal inside a client-side plugin is a Refusal", async () => {
    const opaque = Derivation.define("test.execute.opaque", Column.Int32)<
      Record<string, never>
    >().output(Column.Int32);
    const lowered = new FakeAdapter(seed(), { plugins: [lowerProjection()] });
    await expect(
      PaymentMethod.on(lowered)
        .select((pm) => ({ n: opaque(pm.chargesCount) }))
        .all(),
    ).rejects.toBeInstanceOf(Adapter.Refusal);
  });
});

describe("cancellation", () => {
  test("interrupting the fiber aborts the signal the adapter received", async () => {
    let received: AbortSignal | undefined;
    const adapter = adapterOf((_query, options) => {
      received = options?.signal;
      return new Promise((resolve) => {
        options?.signal?.addEventListener("abort", () => resolve([]));
      });
    });
    const exit = await Effect.runPromiseExit(
      Execute.select(adapter, users).pipe(Effect.timeout("20 millis")),
    );
    expect(exit._tag).toBe("Failure");
    expect(received?.aborted).toBe(true);
  });

  test("a plugin sees the same signal on its context", async () => {
    let seen: AbortSignal | undefined;
    const stacked = new FakeAdapter(seed(), {
      plugins: [
        {
          name: "sig",
          execute: (request, next, context) => {
            seen = context.signal;
            return next(request);
          },
        },
      ],
    });
    await Effect.runPromise(Execute.select(stacked, users));
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen?.aborted).toBe(false);
  });

  test("the promise edge's signal interrupts the statement too", async () => {
    let received: AbortSignal | undefined;
    const adapter = adapterOf((_query, options) => {
      received = options?.signal;
      return new Promise((resolve) => {
        options?.signal?.addEventListener("abort", () => resolve([]));
      });
    });
    const controller = new AbortController();
    const pending = Execute.select(adapter, users);
    const run = Effect.runPromise(pending, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await expect(run).rejects.toThrow();
    expect(received?.aborted).toBe(true);
  });
});
