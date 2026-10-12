import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { User, seed } from "../helpers/models.js";

describe("scope registry", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("enumerates scopes with params, narrowing and the author's metadata", () => {
    const scopes = Model.scopes(User);
    expect(scopes).toEqual([
      {
        name: "admins",
        params: 0,
        narrows: true,
        // the app's own bag, carried verbatim and read by nothing in core
        meta: { title: "Admins", expose: true },
      },
      { name: "byEmail", params: 1 },
    ]);
    // an untagged scope reports neither key at all, rather than undefineds
    expect(Object.keys(scopes[1]!)).toEqual(["name", "params"]);
  });

  test("exposes referenceable scope values on the `scopes` static", () => {
    const ref = User.scopes.byEmail;
    expect(typeof ref).toBe("function");
    expect(ref.scopeName).toBe("byEmail");
    const applied = User.scopes.byEmail("a@x.com");
    // an inert expression node — plain data plus the brand (a symbol key, so
    // introspection goes through own-symbol reflection)
    const node = Object.getOwnPropertySymbols(applied).map(
      (sym) => (applied as unknown as Record<symbol, unknown>)[sym]
    )[0];
    expect(node).toEqual({ kind: "call", name: "byEmail", args: ["a@x.com"] });
  });

  test("tagged and plain scopes are indistinguishable as calls", async () => {
    await User.on(adapter).admins().all();
    expect(json(adapter.lastSelect().conditions)).toEqual([
      { and: [{ operand: { column: "role" }, op: "eq", value: "admin" }] },
    ]);
  });

  test("reserved scope names fail loudly at the definition", () => {
    // The names are smuggled past NoReservedScopes on purpose — the type
    // rejection is asserted in where.test-d.ts; this is the runtime guard.
    expect(() =>
      Model.define("Bad", "bads", { id: Column.Int32 }).scope({
        count: (q: unknown) => q,
      } as unknown as {})
    ).toThrow(/Scope "count" .* collides with a built-in/);
    expect(() =>
      Model.define("Bad2", "bads", { id: Column.Int32 }).scope({
        then: (q: unknown) => q,
      } as unknown as {})
    ).toThrow(/collides with a built-in/);
    expect(() =>
      Model.define("Bad3", "bads", { id: Column.Int32 }).scope({
        query: (q: unknown) => q,
      } as unknown as {})
    ).toThrow(/collides with a built-in/);
    expect(() =>
      Model.define("Bad4", "bads", { id: Column.Int32 }).scope({
        filter: (q: unknown) => q,
      } as unknown as {})
    ).toThrow(/collides with a built-in/);
    expect(() =>
      Model.define("Bad5", "bads", { id: Column.Int32 }).scope({
        alias: (q: unknown) => q,
      } as unknown as {})
    ).toThrow(/collides with a built-in/);
  });

  test("data-driven invocation: membership check then dynamic call", async () => {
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

  // The BLOCK RULE (types pinned in tests/types/scope-compose.test-d.ts):
  // scope bodies may call other scopes on q — typed only for scopes from
  // EARLIER .scope blocks. At runtime the block boundary does not exist
  // (relations attach every scope), pinned here so the docs' warning stays
  // true: a same-block sibling call behind a cast runs, and forfeits typing.
  test("scope bodies chain other scopes; blocks are a type boundary only", async () => {
    class Layered extends Model.define("Layered", "payment_methods", {
      id: Column.Int32,
      kind: Column.Literal("card", "bank"),
      status: Column.Literal("ok", "expired"),
    })
      .scope({
        ok: (q) => q.where({ status: "ok" }),
        // same-block sibling: a type error (hence the cast) — but resolves
        sameBlock: (q) => (q as any).ok().where({ kind: "bank" }),
      })
      .scope({
        okCards: (q) => q.ok().where({ kind: "card" }),
      })
      .base() {}
    const layered = await Layered.on(adapter).okCards().all();
    expect(layered.map((pm) => pm.id)).toEqual([1]);
    // composition nests: the outer scope's group contains the group of the
    // scope its body called, plus the body's own condition
    expect(json(adapter.lastSelect().conditions)).toEqual([
      {
        and: [
          { and: [{ operand: { column: "status" }, op: "eq", value: "ok" }] },
          { operand: { column: "kind" }, op: "eq", value: "card" },
        ],
      },
    ]);
    const sameBlock = await Layered.on(adapter).sameBlock().all();
    expect(sameBlock.map((pm) => pm.id)).toEqual([3]);
  });
});
