import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import { User } from "../helpers/models.js";

// Scope definition options. Core's vocabulary here is `narrows` (pinned in
// narrowing.test-d.ts); everything the app has to say rides `meta`, whose
// shape it declares once as `Registry["scopeMeta"]` — the main program
// declares `{ title?: string; expose?: boolean }` in tests/helpers/registry.ts.
// The undeclared half, where the bag is open, lives in
// tests/registry/unregistered.

describe("scope metadata", () => {
  test("declared keys are typed on read", () => {
    const info = Model.scopes(User)[0]!;
    expectTypeOf(info.meta?.title).toEqualTypeOf<string | undefined>();
    expectTypeOf(info.meta?.expose).toEqualTypeOf<boolean | undefined>();
    // @ts-expect-error — not a declared key
    void info.meta?.description;
  });

  test("the definition site is checked against the declaration", () => {
    void Model.define("Tagged", "taggeds", { id: Column.Int32 }).scope({
      fine: Model.scope((q) => q.where({ id: 1 }), {
        meta: { title: "Fine", expose: true },
      }),
    });
    void Model.define("Typo", "typos", { id: Column.Int32 }).scope({
      mistyped: Model.scope((q) => q.where({ id: 1 }), {
        // @ts-expect-error — a typo is an unknown key, not free-form data
        meta: { titel: "Fine" },
      }),
    });
    void Model.define("Wrong", "wrongs", { id: Column.Int32 }).scope({
      mistyped: Model.scope((q) => q.where({ id: 1 }), {
        // @ts-expect-error — a declared key still has to hold its type
        meta: { title: 7 },
      }),
    });
  });

  test("the options object is closed: metadata cannot ride the top level", () => {
    void Model.define("Loose", "looses", { id: Column.Int32 }).scope({
      // @ts-expect-error — `title` belongs under `meta`
      loose: Model.scope((q) => q.where({ id: 1 }), { title: "Loose" }),
    });
    void Model.define("Fat", "fats", { id: Column.Int32 }).scope({
      // @ts-expect-error — and so does a misspelling of core's own key
      fat: Model.scope((q) => q.where({ id: 1 }), { narows: true }),
    });
  });

  test("metadata and narrowing are independent", async () => {
    class Both extends Model.define("Both", "payment_methods", {
      id: Column.Int32,
      status: Column.Literal("ok", "expired"),
    })
      .scope({
        ok: Model.scope((q) => q.where({ status: "ok" }), {
          narrows: true,
          meta: { title: "OK" },
        }),
        // metadata alone leaves the caller unnarrowed
        listed: Model.scope((q) => q.where({ status: "ok" }), {
          meta: { expose: true },
        }),
      })
      .base() {}

    const narrowed = (await Both.ok().first())!;
    expectTypeOf(narrowed.status).toEqualTypeOf<Column.Branded<"ok", "text">>();
    const plain = (await Both.listed().first())!;
    expectTypeOf(plain.status).toEqualTypeOf<Column.Branded<"ok" | "expired", "text">>();
  });
});
