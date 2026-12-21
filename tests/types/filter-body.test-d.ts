import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import type { FilterRelation } from "../../src/model/Relation.js";
import type Scope from "../../src/model/Scope.js";

// The filter-shaped scope body (forwarded-scopes.md, "the filter-shaped
// body type"): bodies receive FilterRelation — `where` (every arm),
// `narrow`, and earlier-block scopes; everything that isn't filtering is
// absent, so the states the conditions-only contract refuses are
// unwritable at authoring time. ADVISORY by design: `(q: any) =>` bodies
// satisfy anything, and the first-application probe stays the runtime
// source of truth (tests/runtime/forwarded-scopes.test.ts).

const columns = {
  id: Column.Int32,
  kind: Column.Literal("card", "bank"),
  status: Column.Literal("ok", "expired"),
};

describe("the filter-shaped scope body", () => {
  test("refused states are unwritable — including one scope call deep", () => {
    void Model.define("FB1", "payment_methods", columns).scope({
      // @ts-expect-error — order is not filtering
      ordered: (q) => q.order((pm) => pm.id),
    });
    void Model.define("FB2", "payment_methods", columns).scope({
      // @ts-expect-error — limit is not filtering
      limited: (q) => q.limit(10),
    });
    void Model.define("FB3", "payment_methods", columns).scope({
      // @ts-expect-error — bodies cannot include (no `I` on the shape)
      including: (q) => q.includes({}),
    });
    void Model.define("FB4", "payment_methods", columns).scope({
      // @ts-expect-error — a terminal is exactly as much not-a-filter as
      // order (and `Def`'s return no longer admits a Promise)
      terminal: (q) => q.all(),
    });
    void Model.define("FB5", "payment_methods", columns).scope({
      // @ts-expect-error — writes are not filtering
      destructive: (q) => q.deleteAll(),
    });
    void Model.define("FB6", "payment_methods", columns)
      .scope({ ok: (q) => q.where({ status: "ok" }) })
      .scope({
        // @ts-expect-error — the scope methods RETURN the filter shape too;
        // order does not come back one call deep
        deep: (q) => q.ok().order((pm) => pm.id),
      });
  });

  test("filtering states stay writable: every where arm, narrow, composition", () => {
    void Model.define("FB7", "payment_methods", columns)
      .scope({
        cards: (q) => q.where({ kind: "card" }),
        busy: (q) => q.where((pm) => pm.id.gt(0)),
      })
      .scope({
        okCards: (q) => q.cards().where({ status: "ok" }),
        narrowed: (q) => q.narrow<{ kind: "card" }>(),
        // scope bodies are the documented home of Condition.native — the
        // native `where` arm rides the filter shape
        heavy: (q) =>
          q.where(
            Condition.native("payment_methods", (eb) =>
              eb("charges_count", ">", 5),
            ),
          ),
        curried: (q) => (kind: "card" | "bank") => q.where({ kind }),
      });
  });

  test("`(q: any) =>` bodies still compile (the documented pattern; advisory mask)", () => {
    void Model.define("FB8", "payment_methods", columns).scope({
      loose: (q: any) => q.where({ kind: "card" }),
    });
  });

  test("the relTypes phantom rides BOTH directions", async () => {
    // a model's instance: a hand-rolled instance type carries no key sets
    // and is refused by every refs type (refs-by-name.test-d.ts)
    class Fb extends Model.define("Fb", "payment_methods", columns).base() {}
    type Inst = Fb;
    // RETURN direction: BodyNarrow/OpaqueOf read the returned relation's
    // phantom through the filter shape
    const cards = (q: FilterRelation<Inst, {}, {}, "payment_methods">) =>
      q.where({ kind: "card" });
    expectTypeOf<Scope.BodyNarrow<typeof cards>>().toEqualTypeOf<{
      readonly kind: "card";
    }>();
    const heavy = (q: FilterRelation<Inst, {}, {}, "payment_methods">) =>
      q.where(
        Condition.native("payment_methods", (eb) =>
          eb("charges_count", ">", 5),
        ),
      );
    expectTypeOf<Scope.OpaqueOf<typeof heavy>>().toEqualTypeOf<true>();
    expectTypeOf<Scope.OpaqueOf<typeof cards>>().toEqualTypeOf<false>();
    // PARAMETER direction: Scope.DefInst types the narrows CONTRACT's keys
    // (a declared shape the body must imply — checked at Model.scope)
    void Model.scope(
      (q: FilterRelation<Inst, {}, {}, "payment_methods">) =>
        q.where({ kind: "card" }),
      { narrows: { kind: "card" } },
    );
    void Model.scope(
      // @ts-expect-error — the body does not imply the declared narrows
      (q: FilterRelation<Inst, {}, {}, "payment_methods">) =>
        q.where({ kind: "card" }),
      { narrows: { kind: "bank" } },
    );
    // ...and end to end: a narrows-tagged scope through the body type still
    // narrows the chain's records
    class FB9 extends Model.define("FB9", "payment_methods", columns)
      .scope({
        cards: Model.scope((q) => q.where({ kind: "card" }), {
          narrows: true,
        }),
      })
      .base() {}
    const record = (await FB9.cards().first())!;
    const kind: "card" = record.kind;
    void kind;
    // @ts-expect-error — narrowed away
    const bad: "bank" = record.kind;
    void bad;
  });
});
