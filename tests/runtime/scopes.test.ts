import { beforeEach, describe, expect, it } from "vitest";
import Model from "../../src/Model.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { User, seed } from "../helpers/models.js";

describe("scope registry", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  it("enumerates scopes with params and tagged metadata", () => {
    const scopes = Model.scopes(User);
    expect(scopes).toEqual([
      {
        name: "admins",
        params: 0,
        meta: { narrows: true, title: "Admins", expose: true },
      },
      { name: "byEmail", params: 1, meta: undefined },
    ]);
  });

  it("exposes referenceable scope values on the `scopes` static", () => {
    const ref = User.scopes.byEmail;
    expect(typeof ref).toBe("function");
    expect(ref.scopeName).toBe("byEmail");
    const applied = User.scopes.byEmail("a@x.com");
    // an inert expression node — plain data plus the brand (a symbol key, so
    // introspection goes through own-symbol reflection)
    const node = Object.getOwnPropertySymbols(applied).map(
      (sym) => (applied as unknown as Record<symbol, unknown>)[sym],
    )[0];
    expect(node).toEqual({ kind: "call", name: "byEmail", args: ["a@x.com"] });
  });

  it("tagged and plain scopes are indistinguishable as calls", async () => {
    await User.on(adapter).admins().all();
    expect(adapter.lastSelect().conditions).toEqual([
      { column: "role", op: "eq", value: "admin" },
    ]);
  });

  it("reserved scope names fail loudly at the definition", () => {
    // The names are smuggled past NoReservedScopes on purpose — the type
    // rejection is asserted in where.test-d.ts; this is the runtime guard.
    expect(() =>
      Model.define("Bad", "bads", { id: Model.Number }).scope({
        count: (q: unknown) => q,
      } as unknown as {}),
    ).toThrow(/Scope "count" .* collides with a built-in/);
    expect(() =>
      Model.define("Bad2", "bads", { id: Model.Number }).scope({
        then: (q: unknown) => q,
      } as unknown as {}),
    ).toThrow(/collides with a built-in/);
    expect(() =>
      Model.define("Bad3", "bads", { id: Model.Number }).scope({
        query: (q: unknown) => q,
      } as unknown as {}),
    ).toThrow(/collides with a built-in/);
    expect(() =>
      Model.define("Bad4", "bads", { id: Model.Number }).scope({
        filter: (q: unknown) => q,
      } as unknown as {}),
    ).toThrow(/collides with a built-in/);
    expect(() =>
      Model.define("Bad5", "bads", { id: Model.Number }).scope({
        alias: (q: unknown) => q,
      } as unknown as {}),
    ).toThrow(/collides with a built-in/);
  });

  it("data-driven invocation: membership check then dynamic call", async () => {
    const name = "byEmail" as string; // arrives as data, e.g. a saved query
    expect(name in User.scopes).toBe(true);
    expect("deleteAll" in User.scopes).toBe(false);
    // dynamic string dispatch is inherently untyped — narrow to the call shape
    const scopes = User.on(adapter) as unknown as Record<
      string,
      (...args: unknown[]) => Model.Relation<User, {}>
    >;
    const found = await scopes[name]!("b@x.com").all();
    expect(found.map((u) => u.id)).toEqual([2]);
  });
});
