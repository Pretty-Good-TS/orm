import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type Model from "../../src/Model.js";
import Orm from "../../src/Orm.js";
import type Adapter from "../../src/query/Adapter.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { User, seed } from "../helpers/models.js";
import { configureAdapter } from "../helpers/registry.js";

describe("execution routing", () => {
  let defaultAdapter: FakeAdapter;
  let explicit: FakeAdapter;

  beforeEach(() => {
    defaultAdapter = new FakeAdapter(seed());
    explicit = new FakeAdapter(seed());
  });

  afterEach(() => {
    Orm.configure({ adapter: undefined });
    User.adapter = undefined;
  });

  test("throws a descriptive error when nothing is configured", async () => {
    await expect(User.first()).rejects.toThrow(
      /Orm\.configure\(\{ adapter \}\)/
    );
  });

  test("resolves explicit .on over the per-model override over the default", async () => {
    const override = new FakeAdapter(seed());
    configureAdapter(defaultAdapter);

    await User.first();
    expect(defaultAdapter.selects()).toHaveLength(1);

    User.adapter = override;
    await User.first();
    expect(override.selects()).toHaveLength(1);
    expect(defaultAdapter.selects()).toHaveLength(1);

    await User.on(explicit).first();
    expect(explicit.selects()).toHaveLength(1);
    expect(override.selects()).toHaveLength(1);
  });

  test("records capture their executor: lazy loads stay on the loading adapter", async () => {
    configureAdapter(defaultAdapter);
    const user = await User.on(explicit).find(1);
    await user!.paymentMethods;
    expect(explicit.selects()).toHaveLength(2);
    expect(defaultAdapter.selects()).toHaveLength(0);
  });

  test("Orm.transaction routes and refuses lazy loads after completion", async () => {
    configureAdapter(defaultAdapter);
    const leaked = await Orm.transaction(async (tx) => {
      const user = await User.on(tx).find(1);
      // inside the transaction lazy loads work and go to the tx
      const methods = await user!.paymentMethods;
      expect(methods.length).toBeGreaterThan(0);
      return user!;
    });
    // the tx has completed — a lazy load through it must throw, descriptively
    await expect(async () => {
      await leaked.profile;
    }).rejects.toThrow(/transaction has completed/);
    // the refused load never reached the underlying adapter (the fake's
    // transaction hands back itself, so in-tx selects appear on its log)
    expect(defaultAdapter.selects()).toHaveLength(2);
  });

  test("nested transactions join the current one and stay guarded", async () => {
    configureAdapter(defaultAdapter);
    const record = await Orm.transaction(async (tx) => {
      let inner: Model.RecordType<User> | undefined;
      // joining: the nested callback gets the SAME guarded adapter
      await tx.transaction!(async (nested) => {
        expect(nested).toBe(tx);
        inner = await User.on(nested).find(1);
      });
      // records from the nested block stay usable while the outer tx is open
      expect((await inner!.paymentMethods).length).toBeGreaterThan(0);
      return inner!;
    });
    // ...and refuse once the OUTER transaction completes
    await expect(async () => {
      await record.profile;
    }).rejects.toThrow(/transaction has completed/);
  });

  test("the tx guard passes the adapter's own surface through", async () => {
    configureAdapter(defaultAdapter);
    await Orm.transaction(async (tx) => {
      await User.on(tx).find(1);
      // The guard wraps only the Adapter query surface; anything else the
      // concrete adapter exposes rides through by prototype delegation —
      // which is what lets tx carry the registered adapter type honestly.
      const fake = tx as unknown as FakeAdapter;
      expect(fake.selects()).toHaveLength(1);
      expect(Object.getPrototypeOf(tx)).toBe(defaultAdapter);
    });
  });

  test("Orm.transaction demands the capability", async () => {
    const incapable: Adapter = {
      capabilities: { jsonEquality: true },
      select: async () => [],
      count: async () => 0,
      update: async () => 0,
      delete: async () => 0,
      classifyError: (error) => new Orm.QueryFailed({ cause: error }),
    };
    configureAdapter(incapable);
    await expect(Orm.transaction(async () => {})).rejects.toThrow(
      /does not support transactions/
    );
  });

  test("Model.query demands the native-query capability", async () => {
    configureAdapter(defaultAdapter);
    // the FakeAdapter speaks only the IR — no native surface
    expect(() => (User as any).query).toThrow(/no native query surface/);
    expect(() => (User.admins() as any).query).toThrow(
      /no native query surface/
    );
    const user = (await User.find(1))!;
    expect(() => (user.paymentMethods as any).query).toThrow(
      /no native query surface/
    );
    // the composed-filter surface is a separate capability, same regime
    expect(() => (User.admins() as any).filter).toThrow(
      /no composed-filter surface/
    );
    expect(() => (User.admins() as any).filterAs("u")).toThrow(
      /no composed-filter surface/
    );
    // Model.cols / Model.alias are pure naming — no adapter involved at all
    expect(User.cols.email).toBe("users.email");
    expect(User.alias("u").cols.email).toBe("u.email");
  });

  test("Model.query with nothing configured gives the configure hint", () => {
    expect(() => (User as any).query).toThrow(
      /Orm\.configure\(\{ adapter \}\)/
    );
  });
});
