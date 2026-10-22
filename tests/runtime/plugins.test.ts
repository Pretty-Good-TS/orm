import { beforeEach, describe, expect, test } from "vitest";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import { flattenScopes } from "../../src/plugins/flatten-scopes.js";
import { forwardScopes } from "../../src/plugins/forward-scopes.js";
import { lowerCompositeComparisons } from "../../src/plugins/lower-composite-comparisons.js";
import { lowerIncludes } from "../../src/plugins/lower-includes.js";
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { lowerScopes } from "../../src/plugins/lower-scopes.js";
import { pglite, translateDriverDates } from "../../src/plugins/translate-driver-dates.js";
import Statements from "../helpers/statements.js";
import Adapter from "../../src/query/Adapter.js";
import Orm from "../../src/Orm.js";
import Condition from "../../src/model/Condition.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { PaymentMethod, User, seed } from "../helpers/models.js";

// The adapter plugin seam (Adapter.Plugin): statement middleware core drives
// around every portable statement — the general home for machinery an
// adapter composes in rather than implements (the lower-uncorrelated-subqueries plugin is the
// first). Native surfaces (`query`/`filter`) execute outside the stack and
// are deliberately NOT covered here — see through.test.ts's anchor test.
// Construction-time composition (defaults + the consumer's `plugins`
// option, `Adapter.Base`) is pinned in its own describe below.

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

  test("every shipped plugin passes an insert request through untouched", async () => {
    const stacked = new FakeAdapter(seed(), {
      plugins: [
        lowerIncludes(),
        lowerProjection(),
        lowerScalarAggregates(),
        lowerUncorrelatedSubqueries(),
        lowerCompositeComparisons(),
        flattenScopes(),
        forwardScopes(),
        lowerScopes({ models: [User] }),
        translateDriverDates({ models: [User], ...pglite }),
      ],
    });
    const query: Query.Insert = {
      type: "insert",
      model: "Feature",
      table: "features",
      rows: [{ name: "flags", beta: false }],
      returning: true,
    };
    expect(await Statements.insert(stacked, query)).toEqual([{ id: 4, name: "flags", beta: false }]);
    expect(stacked.calls).toEqual([{ method: "insert", query }]);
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

// A minimal `Adapter.Base` subclass, delegating execution to a FakeAdapter.
// Real adapters hard-code their default set in the `super` call; the test
// subclass forwards it as a parameter so each pin can choose one. `P` is
// `string` — a legible stand-in for a native-predicate form, so binding
// resolution asserts on plain values.
class RestishAdapter extends Adapter.Base<string> {
  readonly capabilities = { jsonEquality: true } as const;
  constructor(
    private readonly fake: FakeAdapter,
    options?: Adapter.Base.Options<string>,
    defaults?: readonly Adapter.PluginEntry<string>[],
  ) {
    super(options, defaults);
  }
  select(query: Query.Select) {
    return this.fake.select(query);
  }
  count(query: Query.Select) {
    return this.fake.count(query);
  }
  insert(query: Query.Insert) {
    return this.fake.insert(query);
  }
  update(query: Query.Update) {
    return this.fake.update(query);
  }
  delete(query: Query.Delete) {
    return this.fake.delete(query);
  }
  classifyError(error: unknown) {
    return this.fake.classifyError(error);
  }
  /** The protected resolution surface, exposed for the mounting pins. */
  resolve(condition: { custom: string; args: unknown }) {
    return this.customPredicate(condition);
  }
}

describe("construction-time composition (Adapter.Base)", () => {
  test("consumer plugins wrap OUTSIDE the implementation's default set", async () => {
    const log: string[] = [];
    const composed = new RestishAdapter(
      new FakeAdapter(seed()),
      { plugins: [observer("consumer", log)] },
      [observer("default", log)],
    );
    await User.on(composed).all();
    // Observability a consumer adds sees everything; the cures an adapter
    // ships with stay closest to it.
    expect(log).toEqual(["consumer:select:users", "default:select:users"]);
    expect(composed.plugins.map((p) => p.name)).toEqual([
      "consumer",
      "default",
    ]);
  });

  test("the default set alone runs without any options", async () => {
    const log: string[] = [];
    const composed = new RestishAdapter(new FakeAdapter(seed()), undefined, [
      observer("default", log),
    ]);
    await User.on(composed).all();
    expect(log).toEqual(["default:select:users"]);
  });

  test("the function form receives the defaults and returns the WHOLE stack", async () => {
    const log: string[] = [];
    const composed = new RestishAdapter(
      new FakeAdapter(seed()),
      {
        // Full control — drop one default, keep the other, sandwich it.
        plugins: (defaults) => [
          observer("outer", log),
          ...defaults.filter((p) => p.name !== "unwanted"),
          observer("inner", log),
        ],
      },
      [observer("default", log), observer("unwanted", log)],
    );
    expect(composed.plugins.map((p) => p.name)).toEqual([
      "outer",
      "default",
      "inner",
    ]);
    await User.on(composed).all();
    expect(log).toEqual([
      "outer:select:users",
      "default:select:users",
      "inner:select:users",
    ]);
  });

  test("the function form governs binding collection too — a dropped default unmounts", () => {
    const nearby = Condition.custom("test.fn.nearby")<{ km: number }>();
    const binder = Adapter.Conditions.binder<string>();
    const geo = {
      name: "geo",
      conditions: [binder.custom(nearby, ({ km }) => `distance < ${km}`)],
    };
    const kept = new RestishAdapter(
      new FakeAdapter(seed()),
      { plugins: (defaults) => defaults },
      [geo],
    );
    expect(kept.resolve({ custom: "test.fn.nearby", args: { km: 5 } })).toBe(
      "distance < 5",
    );
    const dropped = new RestishAdapter(
      new FakeAdapter(seed()),
      { plugins: () => [] },
      [geo],
    );
    expect(() =>
      dropped.resolve({ custom: "test.fn.nearby", args: { km: 5 } }),
    ).toThrow(/no binding mounted/);
  });

  test("a default plugin's capabilities contribute to the effective set", () => {
    const composed = new RestishAdapter(new FakeAdapter(seed()), undefined, [
      { name: "cure", capabilities: { correlatedSubqueries: true } },
    ]);
    expect(Adapter.effectiveCapabilities(composed).correlatedSubqueries).toBe(
      true,
    );
  });

  test("condition bindings mount through plugins — consumer and default sets alike", () => {
    const inRegion = Condition.custom("test.inRegion")<{ region: string }>();
    const nearby = Condition.custom("test.nearby")<{ km: number }>();
    const binder = Adapter.Conditions.binder<string>();
    const composed = new RestishAdapter(
      new FakeAdapter(seed()),
      {
        plugins: [
          {
            name: "regions",
            conditions: [
              binder.custom(inRegion, ({ region }) => `region = ${region}`),
            ],
          },
        ],
      },
      [
        {
          name: "geo",
          conditions: [binder.custom(nearby, ({ km }) => `distance < ${km}`)],
        },
      ],
    );
    // Identity path (the definition rides the constructed condition) and
    // the rehydrated wire-name path resolve to the mounted compilers.
    expect(composed.resolve(inRegion({ region: "us" }) as any)).toBe(
      "region = us",
    );
    expect(composed.resolve({ custom: "test.nearby", args: { km: 5 } })).toBe(
      "distance < 5",
    );
    // Unmounted stays a loud refusal, pointing at the plugin entry.
    expect(() =>
      composed.resolve({ custom: "test.unmounted", args: {} }),
    ).toThrow(/no binding mounted.*plugins/s);
  });

  test("a wire-name collision across plugins is refused, naming both", () => {
    const a = Condition.custom("test.dup")<{ v: number }>();
    const b = Condition.custom("test.dup")<{ v: number }>();
    const binder = Adapter.Conditions.binder<string>();
    expect(
      () =>
        new RestishAdapter(
          new FakeAdapter(seed()),
          {
            plugins: [
              { name: "first", conditions: [binder.custom(a, ({ v }) => `a ${v}`)] },
            ],
          },
          [
            { name: "second", conditions: [binder.custom(b, ({ v }) => `b ${v}`)] },
          ],
        ),
    ).toThrow(/"test\.dup" \(plugins "first" and "second"\)/);
  });
});

describe("composition by flattening (Adapter.PluginEntry)", () => {
  test("nested lists are presets; falsy entries are conditionals", async () => {
    const log: string[] = [];
    // A preset: one factory returning a whole stack slice — composes as
    // ONE entry, its plugins mounting adjacently in its own order.
    const preset = (): Adapter.PluginEntry<string>[] => [
      observer("preset:a", log),
      false,
      [observer("preset:b", log)], // presets nest arbitrarily deep
    ];
    const wanted = false as boolean;
    const composed = new RestishAdapter(new FakeAdapter(seed()), {
      plugins: [
        observer("first", log),
        preset(),
        wanted && observer("dropped", log),
        undefined,
        observer("last", log),
      ],
    });
    expect(composed.plugins.map((p) => p.name)).toEqual([
      "first",
      "preset:a",
      "preset:b",
      "last",
    ]);
    await User.on(composed).all();
    expect(log).toEqual([
      "first:select:users",
      "preset:a:select:users",
      "preset:b:select:users",
      "last:select:users",
    ]);
  });

  test("the defaults channel and the function form flatten too — defaults arrive flat", () => {
    const log: string[] = [];
    const composed = new RestishAdapter(
      new FakeAdapter(seed()),
      {
        // The function form still receives FLAT defaults (surgery code
        // indexes and filters plainly) and may return a nested list.
        plugins: (defaults) => {
          expect(defaults.map((p) => p.name)).toEqual(["d:a", "d:b"]);
          return [[observer("outer", log)], defaults, false];
        },
      },
      [[observer("d:a", log), [observer("d:b", log)]], undefined],
    );
    expect(composed.plugins.map((p) => p.name)).toEqual(["outer", "d:a", "d:b"]);
  });

  test("declarative facets mount through nesting: capabilities and bindings", () => {
    const remote = Condition.custom("test.flat.remote")<{ host: string }>();
    const binder = Adapter.Conditions.binder<string>();
    const composed = new RestishAdapter(new FakeAdapter(seed()), {
      plugins: [
        [
          { name: "cure", capabilities: { correlatedSubqueries: true } },
          [
            {
              name: "geo",
              conditions: [binder.custom(remote, ({ host }) => `at ${host}`)],
            },
          ],
        ],
      ],
    });
    expect(Adapter.effectiveCapabilities(composed).correlatedSubqueries).toBe(
      true,
    );
    expect(
      composed.resolve({ custom: "test.flat.remote", args: { host: "x" } }),
    ).toBe("at x");
  });

  test("FakeAdapter's mounting list flattens like the real surfaces", async () => {
    const log: string[] = [];
    const stacked = new FakeAdapter(seed(), {
      plugins: [[observer("a", log), false, [observer("b", log)]], undefined],
    });
    await User.on(stacked).all();
    expect(log).toEqual(["a:select:users", "b:select:users"]);
  });
});
