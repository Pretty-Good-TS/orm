import { describe, expect, test } from "vitest";
import { Context, Effect } from "effect";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";
import { driverTransaction, FakeAdapter } from "../helpers/FakeAdapter.js";
import { configureAdapter, layerOf } from "../helpers/registry.js";

// afterCommit from application code (writes.md §6): `tx.afterCommit(fn)` in
// the promise form and `Orm.afterCommit(effect)` in the Effect form queue
// onto the transaction's commit queue, the one the `afterCommit` hook uses.

class Boom extends Error {
  readonly _tag = "Boom";
}
class Mailer extends Context.Service<Mailer, { readonly send: (line: string) => void }>()("test/Mailer") {}

const seen: string[] = [];

class Job extends Model.define("Job", "jobs", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  name: Column.String,
})
  .hooks({ afterCommit: (record) => void seen.push(`hook:${record.name}`) })
  .base() {}

class Plain extends Model.define("Plain", "plains", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  name: Column.String,
}).base() {}

const fresh = () => new FakeAdapter({ jobs: [], plains: [] }, { models: [Job, Plain] });
const methods = (adapter: FakeAdapter) => adapter.calls.map((call) => call.method);

/** Runs `body` with `adapter` configured as the default. */
const configured = async <T>(adapter: FakeAdapter, body: () => PromiseLike<T>): Promise<T> => {
  configureAdapter(adapter);
  try {
    return await body();
  } finally {
    configureAdapter(undefined);
  }
};

describe("tx.afterCommit (the promise form)", () => {
  test("entries run after the commit, in queue order, interleaved with hook entries", async () => {
    seen.length = 0;
    const adapter = fresh();
    await configured(adapter, () =>
      Orm.transaction(async (tx) => {
        tx.afterCommit(() => void seen.push("first"));
        await Job.on(tx).create({ name: "a" });
        tx.afterCommit(async () => void seen.push("second"));
        await Job.on(tx).create({ name: "b" });
        tx.afterCommit(() => Effect.sync(() => void seen.push("third")));
        // nothing runs before the commit
        expect(seen).toEqual([]);
        expect(methods(adapter)).not.toContain("commit");
      }),
    );
    expect(methods(adapter).at(-1)).toBe("commit");
    expect(seen).toEqual(["first", "hook:a", "second", "hook:b", "third"]);
  });

  test("a rollback discards the queue", async () => {
    seen.length = 0;
    const adapter = fresh();
    await configured(adapter, async () => {
      await expect(
        Orm.transaction(async (tx) => {
          tx.afterCommit(() => void seen.push("never"));
          throw new Error("abort");
        }),
      ).rejects.toThrow(/abort/);
    });
    expect(methods(adapter)).toEqual(["begin", "rollback"]);
    expect(seen).toEqual([]);
  });

  test("a nested transaction queues onto the outermost one, by either door", async () => {
    seen.length = 0;
    const adapter = fresh();
    await configured(adapter, () =>
      Orm.transaction(async (tx) => {
        await Orm.transaction(async (inner) => {
          inner.afterCommit(() => void seen.push("nested"));
        }).pipe(Effect.provideService(Orm.Adapter, tx), Effect.runPromise);
        await tx.transaction(async (inner) => {
          inner.afterCommit(() => void seen.push("callback"));
        });
        // the inner transactions completed; the outer one has not committed
        expect(seen).toEqual([]);
        tx.afterCommit(() => void seen.push("outer"));
      }),
    );
    expect(methods(adapter)).toEqual(["begin", "commit"]);
    expect(seen).toEqual(["nested", "callback", "outer"]);
  });

  test("the callback receives the adapter the transaction was opened over, usable after the commit", async () => {
    const adapter = fresh();
    let received: unknown;
    await configured(adapter, () =>
      Orm.transaction(async (tx) => {
        tx.afterCommit(async (opened) => {
          received = opened;
          await Plain.on(opened).create({ name: "after" });
        });
      }),
    );
    expect(received).toBe(adapter);
    expect(methods(adapter)).toEqual(["begin", "commit", "insert"]);
  });

  test("a failing entry fails the terminal after the commit, and the later entries still run", async () => {
    seen.length = 0;
    const adapter = fresh();
    await configured(adapter, async () => {
      await expect(
        Orm.transaction(async (tx) => {
          await Plain.on(tx).create({ name: "kept" });
          tx.afterCommit(async () => {
            throw new Boom();
          });
          tx.afterCommit(() => void seen.push("later"));
        }),
      ).rejects.toBeInstanceOf(Boom);
    });
    expect(methods(adapter)).toEqual(["begin", "insert", "commit"]);
    expect(adapter.tables["plains"]).toHaveLength(1);
    expect(seen).toEqual(["later"]);
  });

  test("a throwing or rejecting entry rejects the terminal with the thrown value", async () => {
    const adapter = fresh();
    await configured(adapter, async () => {
      await expect(
        Orm.transaction(async (tx) => {
          tx.afterCommit(() => {
            throw new Error("sync");
          });
        }),
      ).rejects.toThrow(/sync/);
      await expect(
        Orm.transaction(async (tx) => {
          tx.afterCommit(async () => {
            throw new Error("async");
          });
        }),
      ).rejects.toThrow(/async/);
    });
    expect(methods(adapter).filter((method) => method === "commit")).toHaveLength(2);
  });

  test("a completed transaction refuses, naming the cure, and runs nothing", async () => {
    seen.length = 0;
    const adapter = fresh();
    const leaked = await configured(adapter, () => Orm.transaction(async (tx) => tx));
    expect(() => leaked.afterCommit(() => void seen.push("never"))).toThrow(
      /afterCommit needs an open transaction.*Orm\.transaction.*call the function directly/,
    );
    expect(seen).toEqual([]);
  });

  test("only a transaction adapter carries the method", () => {
    expect("afterCommit" in fresh()).toBe(false);
  });

  test("inside a driver transaction the ORM did not open, it is refused naming the cure", async () => {
    seen.length = 0;
    const raw = driverTransaction(fresh());
    await configured(raw, async () => {
      await expect(
        Orm.transaction(async (tx) => {
          tx.afterCommit(() => void seen.push("never"));
        }),
      ).rejects.toThrow(/driver transaction the ORM did not open.*Orm\.transaction/);
    });
    expect(seen).toEqual([]);
  });
});

describe("Orm.afterCommit (the Effect form)", () => {
  test("entries run after the commit, in queue order, interleaved with hook entries", async () => {
    seen.length = 0;
    const adapter = fresh();
    await Effect.runPromise(
      Orm.transaction(
        Effect.gen(function* () {
          yield* Orm.afterCommit(Effect.sync(() => void seen.push("first")));
          yield* Job.create({ name: "a" });
          yield* Orm.afterCommit(Effect.sync(() => void seen.push("second")));
          expect(seen).toEqual([]);
        }),
      ).pipe(Effect.provide(layerOf(adapter))),
    );
    expect(methods(adapter)).toEqual(["begin", "insert", "commit"]);
    expect(seen).toEqual(["first", "hook:a", "second"]);
  });

  test("a rollback discards the queue", async () => {
    seen.length = 0;
    const adapter = fresh();
    const exit = await Effect.runPromiseExit(
      Orm.transaction(
        Effect.gen(function* () {
          yield* Orm.afterCommit(Effect.sync(() => void seen.push("never")));
          return yield* Effect.fail(new Boom());
        }),
      ).pipe(Effect.provide(layerOf(adapter))),
    );
    expect(exit._tag).toBe("Failure");
    expect(methods(adapter)).toEqual(["begin", "rollback"]);
    expect(seen).toEqual([]);
  });

  test("a nested transaction queues onto the outermost one", async () => {
    seen.length = 0;
    const adapter = fresh();
    await Effect.runPromise(
      Orm.transaction(
        Effect.gen(function* () {
          yield* Orm.transaction(Orm.afterCommit(Effect.sync(() => void seen.push("nested"))));
          expect(seen).toEqual([]);
          yield* Orm.afterCommit(Effect.sync(() => void seen.push("outer")));
        }),
      ).pipe(Effect.provide(layerOf(adapter))),
    );
    expect(methods(adapter)).toEqual(["begin", "commit"]);
    expect(seen).toEqual(["nested", "outer"]);
  });

  test("the entry runs with the opener's adapter as Orm.Adapter and the services it was queued under", async () => {
    seen.length = 0;
    const adapter = fresh();
    let ambient: unknown;
    await Effect.runPromise(
      Orm.transaction(
        Orm.afterCommit(
          Effect.gen(function* () {
            ambient = yield* Orm.Adapter;
            (yield* Mailer).send("sent");
            yield* Plain.create({ name: "after" }).pipe(Effect.orDie);
          }),
          // provided inside the body only: the entry keeps it past the commit
        ).pipe(Effect.provideService(Mailer, { send: (line) => void seen.push(line) })),
      ).pipe(Effect.provide(layerOf(adapter))),
    );
    expect(ambient).toBe(adapter);
    expect(seen).toEqual(["sent"]);
    expect(methods(adapter)).toEqual(["begin", "commit", "insert"]);
  });

  test("an entry that dies fails the transaction's terminal after the commit, and the later entries still run", async () => {
    seen.length = 0;
    const adapter = fresh();
    const exit = await Effect.runPromiseExit(
      Orm.transaction(
        Effect.gen(function* () {
          yield* Plain.create({ name: "kept" });
          yield* Orm.afterCommit(Effect.die(new Boom()));
          yield* Orm.afterCommit(Effect.sync(() => void seen.push("later")));
        }),
      ).pipe(Effect.provide(layerOf(adapter))),
    );
    expect(exit._tag).toBe("Failure");
    expect(methods(adapter)).toEqual(["begin", "insert", "commit"]);
    expect(adapter.tables["plains"]).toHaveLength(1);
    expect(seen).toEqual(["later"]);
  });

  test("the entry gets its own scope, and the caller's parent span, not the ones it was queued under", async () => {
    seen.length = 0;
    const adapter = fresh();
    let parent: string | undefined;
    await Effect.runPromise(
      Orm.transaction(
        Effect.scoped(
          Orm.afterCommit(
            Effect.gen(function* () {
              yield* Effect.acquireRelease(
                Effect.sync(() => void seen.push("acquire")),
                () => Effect.sync(() => void seen.push("release")),
              );
              seen.push("use");
              const span = yield* Effect.currentParentSpan.pipe(Effect.orDie);
              parent = span._tag === "Span" ? span.name : undefined;
            }),
          ),
        ).pipe(Effect.withSpan("queued-under")),
      ).pipe(Effect.withSpan("caller"), Effect.provide(layerOf(adapter))),
    );
    expect(seen).toEqual(["acquire", "use", "release"]);
    expect(parent).toBe("caller");
  });

  test("awaited at the promise edge it refuses instead of queueing nowhere", async () => {
    seen.length = 0;
    const adapter = fresh();
    await configured(adapter, () =>
      Orm.transaction(async () => {
        // the promise edge runs over the configured adapter, not the transaction
        await expect(Orm.afterCommit(Effect.sync(() => void seen.push("never")))).rejects.toThrow(
          /afterCommit needs an open transaction/,
        );
      }),
    );
    expect(seen).toEqual([]);
  });

  test("outside a transaction it is refused, naming the cure, and never runs the effect", async () => {
    seen.length = 0;
    const adapter = fresh();
    const entry = Orm.afterCommit(Effect.sync(() => void seen.push("never")));
    // over a plain adapter, and with no adapter at all
    await expect(Effect.runPromise(entry.pipe(Effect.provide(layerOf(adapter))))).rejects.toThrow(
      /afterCommit needs an open transaction.*Orm\.transaction.*yield the effect directly/,
    );
    await expect(Effect.runPromise(entry as unknown as Effect.Effect<void>)).rejects.toThrow(
      /afterCommit needs an open transaction/,
    );
    expect(seen).toEqual([]);
    expect(adapter.calls).toEqual([]);
  });

  test("inside a driver transaction the ORM did not open, it is refused naming the cure", async () => {
    seen.length = 0;
    const raw = driverTransaction(fresh());
    await expect(
      Effect.runPromise(
        Orm.transaction(Orm.afterCommit(Effect.sync(() => void seen.push("never")))).pipe(Effect.provide(layerOf(raw))),
      ),
    ).rejects.toThrow(/driver transaction the ORM did not open.*Orm\.transaction/);
    expect(seen).toEqual([]);
  });
});
