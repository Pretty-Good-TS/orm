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
    const ref: any = User.scopes.byEmail;
    expect(typeof ref).toBe("function");
    expect(ref.scopeName).toBe("byEmail");
    const applied: any = User.scopes.byEmail("a@x.com");
    // an inert expression node — plain data plus the brand
    const node = Object.getOwnPropertySymbols(applied).map(
      (sym) => applied[sym],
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
    expect(() =>
      Model.define("Bad", "bads", { id: Model.Number }).scope({
        count: (q: any) => q,
      } as any),
    ).toThrow(/Scope "count" .* collides with a built-in/);
    expect(() =>
      Model.define("Bad2", "bads", { id: Model.Number }).scope({
        then: (q: any) => q,
      } as any),
    ).toThrow(/collides with a built-in/);
  });

  it("data-driven invocation: membership check then dynamic call", async () => {
    const name = "byEmail" as string; // arrives as data, e.g. a saved query
    expect(name in User.scopes).toBe(true);
    expect("deleteAll" in User.scopes).toBe(false);
    const relation = (User.on(adapter) as any)[name]("b@x.com");
    const found = await relation.all();
    expect(found.map((u: any) => u.id)).toEqual([2]);
  });
});
