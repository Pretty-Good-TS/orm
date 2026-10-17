import { Context, Effect } from "effect";
import { describe, expect, test } from "vitest";
import EffectPromise from "../../src/query/EffectPromise.js";

describe("EffectPromise", () => {
  test("is lazy, awaitable, yieldable, and re-runs per consumption", async () => {
    let runs = 0;
    const pending = EffectPromise.make(() =>
      Effect.sync(() => {
        runs += 1;
        return runs;
      }),
    );
    expect(runs).toBe(0);
    expect(await pending).toBe(1);
    expect(await pending).toBe(2);
    const viaGen = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* pending;
      }),
    );
    expect(viaGen).toBe(3);
    expect(Effect.isEffect(pending)).toBe(true);
  });

  test("rejects with the typed failure instance and supports catch/finally", async () => {
    class Boom extends Error {
      readonly _tag = "Boom";
    }
    const pending = EffectPromise.make(() => Effect.fail(new Boom("x")));
    await expect(pending).rejects.toBeInstanceOf(Boom);
    expect(await pending.catch((e) => (e as Boom)._tag)).toBe("Boom");
    let ran = false;
    await pending.finally(() => (ran = true)).catch(() => undefined);
    expect(ran).toBe(true);
  });

  test("a defect rejects with the thrown object itself", async () => {
    const error = new Error("bug");
    const pending = EffectPromise.make(() => Effect.die(error));
    await expect(pending).rejects.toBe(error);
  });

  test("pipe works directly, no asEffect hop", async () => {
    const pending = EffectPromise.make(() => Effect.succeed(1));
    expect(await Effect.runPromise(pending.pipe(Effect.map((n) => n + 1)))).toBe(2);
  });

  test("a bound context is what the promise edge provides", async () => {
    class Svc extends Context.Service<Svc, number>()("test/Svc") {}
    // a service key is itself an Effect of its shape
    const pending = EffectPromise.make(() => Svc, {
      context: Context.make(Svc, 7),
    });
    expect(await pending).toBe(7);
  });

  test("succeed wraps a value", async () => {
    expect(await EffectPromise.succeed([1, 2])).toEqual([1, 2]);
  });
});
