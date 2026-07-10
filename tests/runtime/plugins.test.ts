import { beforeEach, describe, expect, test } from "vitest";
import { lowerUncorrelatedSubqueries } from "../../src/lower-uncorrelated-subqueries.js";
import type Adapter from "../../src/query/Adapter.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { PaymentMethod, User, seed } from "../helpers/models.js";

// The adapter plugin seam (Adapter.Plugin): statement middleware core drives
// around every portable statement — the general home for machinery an
// adapter composes in rather than implements (the lower-uncorrelated-subqueries plugin is the
// first). Native surfaces (`query`/`filter`) execute outside the stack and
// are deliberately NOT covered here — see through.test.ts's anchor test.

/** An observing plugin: records each request kind it sees, touches nothing. */
const observer = (
  name: string,
  log: string[],
): Adapter.Plugin => ({
  name,
  execute: (request, next) => {
    log.push(`${name}:${request.kind}:${(request.query as { table: string }).table}`);
    return next(request);
  },
});

describe("adapter plugins", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("plugins wrap outermost-first, around every statement kind", async () => {
    const log: string[] = [];
    const stacked = new FakeAdapter(seed(), {
      plugins: [observer("outer", log), observer("inner", log)],
    });
    await User.on(stacked).all();
    expect(log).toEqual(["outer:select:users", "inner:select:users"]);
    log.length = 0;
    await User.on(stacked).count();
    await User.on(stacked).where({ id: 1 }).updateAll({ role: "member" });
    await User.on(stacked).where({ id: 99 }).deleteAll();
    expect(log).toEqual([
      "outer:count:users",
      "inner:count:users",
      "outer:update:users",
      "inner:update:users",
      "outer:delete:users",
      "inner:delete:users",
    ]);
  });

  test("context.run re-enters the full stack: outer plugins observe lowering's inner round trips", async () => {
    const log: string[] = [];
    const stacked = new FakeAdapter(seed(), {
      plugins: [observer("trace", log), lowerUncorrelatedSubqueries()],
    });
    await User.on(stacked)
      .where((u) => u.paymentMethods.some())
      .all();
    // the inner select the lower-uncorrelated-subqueries plugin issued is a first-class request:
    // the tracer saw it BEFORE the outer statement completed
    expect(log).toEqual(["trace:select:users", "trace:select:payment_methods"]);
    // and the adapter itself only ever saw literal in-lists
    for (const call of stacked.selects())
      expect(JSON.stringify(call.conditions)).not.toContain("subquery");
  });

  test("a plugin's capabilities contribute to the stack's effective set", async () => {
    // The adapter denies `correlatedSubqueries`; a plugin claiming it lets
    // the gate pass, and the statement flows through to the adapter (whose
    // matcher CAN evaluate exists — the claim is honest here).
    const denied = new FakeAdapter(seed(), {
      capabilities: { correlatedSubqueries: false },
    });
    const correlated = () =>
      PaymentMethod.on(denied).where((pm) =>
        pm.charges.some((c) => c.amount.gt(pm.chargesCount)),
      );
    await expect(correlated().all()).rejects.toThrow(/correlatedSubqueries/);

    const claimed = new FakeAdapter(seed(), {
      capabilities: { correlatedSubqueries: false },
      plugins: [
        { name: "correlated-claim", capabilities: { correlatedSubqueries: true } },
      ],
    });
    const rows = await PaymentMethod.on(claimed)
      .where((pm) => pm.charges.some((c) => c.amount.gt(pm.chargesCount)))
      .all();
    expect(rows.length).toBeGreaterThan(0);
    // additive only: a plugin cannot MASK a capability the adapter has
    const masked = new FakeAdapter(seed(), {
      plugins: [
        { name: "masking", capabilities: { correlatedSubqueries: false } },
      ],
    });
    await expect(
      PaymentMethod.on(masked)
        .where((pm) => pm.charges.some((c) => c.amount.gt(pm.chargesCount)))
        .all(),
    ).resolves.toBeTruthy();
  });

  test("without the lower-uncorrelated-subqueries plugin, an adapter that can't run subqueries fails LOUDLY", async () => {
    // The Adapter contract: execute every condition kind or throw — never
    // skip. FakeAdapter without its `tables` hook cannot evaluate subquery
    // conditions, and says so instead of mis-selecting.
    const naive = new FakeAdapter(seed(), { matcher: { tables: undefined } });
    await expect(
      User.on(naive)
        .where((u) => u.paymentMethods.some())
        .all(),
    ).rejects.toThrow(/No in-memory evaluator for subquery/);
    // mounting the plugin is the cure — same query, same adapter data
    const cured = new FakeAdapter(seed(), {
      matcher: { tables: undefined },
      plugins: [lowerUncorrelatedSubqueries()],
    });
    const rows = await User.on(cured)
      .where((u) => u.paymentMethods.some())
      .all();
    expect(rows.map((u) => u.id)).toEqual([1, 2]);
  });

  test("a plugin may short-circuit: `next` never runs, the adapter never sees the statement", async () => {
    const empty: Adapter.Plugin = {
      name: "always-empty",
      // The generic result type can't see the kind narrowing; the cast
      // records that [] is a select result.
      execute: (request, next) =>
        request.kind === "select"
          ? (Promise.resolve([]) as unknown as ReturnType<typeof next>)
          : next(request),
    };
    const stacked = new FakeAdapter(seed(), { plugins: [empty] });
    expect(await User.on(stacked).all()).toEqual([]);
    expect(stacked.calls).toHaveLength(0);
    // other kinds pass through untouched
    expect(await User.on(stacked).count()).toBe(2);
  });
});
