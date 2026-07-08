import { describe, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";

// Scopes composing scopes — the BLOCK RULE: a scope body's `q` carries the
// scopes of EARLIER `.scope({...})` blocks only. Same-block siblings resolve
// at runtime (pinned in tests/runtime/scopes.test.ts) but are a type error —
// necessarily: every body is context-sensitive (unannotated `q`), so the
// block's own type cannot appear in its members' contextual types with
// precise results (ThisType resolves siblings to the loose constraint —
// probed 2026-07-07, recorded in docs/implementation-plan.md).

class Layered extends Model.define("Layered", "payment_methods", {
  id: Column.Number,
  kind: Column.Literal("card", "bank"),
  status: Column.Literal("ok", "expired"),
})
  .scope({
    ok: Model.scope((q) => q.where({ status: "ok" }), { narrows: true }),
    byKind: (q) => (kind: "card" | "bank") => q.where({ kind }),
  })
  .scope({
    okCards: Model.scope((q) => q.ok().where({ kind: "card" }), {
      narrows: true,
    }),
    // curried earlier-block scopes chain too
    okOfKind: (q) => (kind: "card" | "bank") => q.ok().byKind(kind),
  })
  .base() {}

describe("scope-through-scope composition types", () => {
  test("a later block's q carries earlier blocks' scopes", async () => {
    void (await Layered.okCards().all());
    void (await Layered.okOfKind("card").first());
  });

  test("narrowing flows through the chained call — with negative pins", async () => {
    const row = (await Layered.okCards().first())!;
    const status: "ok" = row.status; // from ok(), through the chain
    const kind: "card" = row.kind; // from okCards' own criteria
    void status;
    void kind;
    // @ts-expect-error — narrowed away (an unused directive here would mean
    // `any` is leaking through the chain)
    const bad: "expired" = row.status;
    void bad;
    // @ts-expect-error — an unscoped row stays wide
    const wide: "card" = (await Layered.first())!.kind;
    void wide;
  });

  test("a SAME-block sibling call is a type error", () => {
    void Model.define("SameBlock", "payment_methods", {
      id: Column.Number,
      kind: Column.Literal("card", "bank"),
      status: Column.Literal("ok", "expired"),
    }).scope({
      ok: (q) => q.where({ status: "ok" }),
      // @ts-expect-error — `ok` is declared in this block; q predates it
      okCards: (q) => q.ok().where({ kind: "card" }),
    });
  });
});
