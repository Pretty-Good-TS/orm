import { afterEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Condition from "../../src/model/Condition.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Matcher from "../../src/query/Matcher.js";
import Orm from "../../src/Orm.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { PaymentMethod, seed } from "../helpers/models.js";

// Custom conditions (`Condition.custom`): named, portable predicates whose
// definition carries its own in-memory semantics (`matches`) — the matcher
// follows the definition riding on the value, so nothing registers anywhere.
// This suite pins the dialect-independent half: evaluation, three-valued
// semantics, the override channel, derived preload serving (restored by
// `matches`, degraded without). Compilation — the dialect-bound half — lives
// in tests/integration/kysely.test.ts with the mounting surfaces.

const chargesAbove = Condition.custom("test.chargesAbove")<{ min: number }>({
  matches: (row, { min }) =>
    typeof row.charges_count === "number" ? row.charges_count > min : undefined,
});

// Three-valued semantics: a zero count is UNKNOWN, not false — the row is
// selected by neither the condition nor its negation (SQL's rule).
const flagged = Condition.custom("test.flagged")<Record<string, never>>({
  matches: (row) =>
    row.charges_count === 0 ? undefined : (row.charges_count as number) > 5,
});

// No `matches`: opaque to the matcher — evaluation refuses, `supports`
// reports false, derived preload serving degrades to a lazy query.
const opaque = Condition.custom("test.opaque")<Record<string, never>>();

// A private model pair over the shared tables (the shared models stay
// untouched, same rule as the native suite), so SCOPES can carry custom
// conditions for the preload-serving pins.
class CustomPaymentMethod extends Model.define(
  "CustomPaymentMethod",
  "payment_methods",
  {
    id: Column.Int32,
    userId: Column.Int32,
    chargesCount: Column.Int32,
  }
)
  .associations(
    (Base) =>
      class extends Base {
        user = Association.belongsTo(CustomUser);
      },
  )
  .scope({
    above: (q) => q.where(chargesAbove({ min: 5 })),
    weird: (q) => q.where(opaque({})),
  })
  .base() {}

class CustomUser extends Model.define("CustomUser", "users", {
  id: Column.Int32,
  email: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        paymentMethods = Association.hasMany(CustomPaymentMethod, { inverse: (c) => c.user });
      },
  )
  .base() {}

describe("custom conditions (definition-site semantics)", () => {
  afterEach(() => {
    Orm.configure({ matcher: undefined });
  });

  test("filters rows through the definition's matches — no registration", async () => {
    const fake = new FakeAdapter(seed());
    const rows = await PaymentMethod.on(fake)
      .where(chargesAbove({ min: 5 }))
      .all();
    expect(rows.map((pm) => pm.id).sort()).toEqual([1, 4]);
  });

  test("is three-valued: UNKNOWN selects under neither the condition nor not()", async () => {
    const fake = new FakeAdapter(seed());
    const yes = await PaymentMethod.on(fake).where(flagged({})).all();
    expect(yes.map((pm) => pm.id).sort()).toEqual([1, 4]);
    const no = await PaymentMethod.on(fake)
      .where(() => Model.not(flagged({})))
      .all();
    // id 2 (charges_count 0 → UNKNOWN) appears in NEITHER result.
    expect(no.map((pm) => pm.id)).toEqual([3]);
  });

  test("composes through combinators in the builder form", async () => {
    const fake = new FakeAdapter(seed());
    const rows = await PaymentMethod.on(fake)
      .where((pm) => Model.or(pm.kind.eq("bank"), chargesAbove({ min: 9 })))
      .all();
    expect(rows.map((pm) => pm.id).sort()).toEqual([1, 3, 4]);
  });

  test("the wire form is plain JSON — the definition never serializes", () => {
    const condition = chargesAbove({ min: 5 });
    expect(JSON.parse(JSON.stringify(condition))).toEqual({
      custom: "test.chargesAbove",
      args: { min: 5 },
    });
  });

  test("refuses an empty wire name at declaration", () => {
    expect(() => Condition.custom("")).toThrow(/wire name/);
  });

  test("without matches it is unsupported, and evaluation explains itself", () => {
    const matcher = Matcher.create();
    const condition = opaque({}) as any;
    expect(matcher.supports([condition])).toBe(false);
    expect(() => matcher.evaluate(condition, {})).toThrow(
      /"test\.opaque" has no in-memory semantics/
    );
    // With matches, the same probe passes — the definition IS the support.
    expect(matcher.supports([chargesAbove({ min: 1 }) as any])).toBe(true);
    // The probe walks combinator values: one opaque arm poisons the group,
    // transparent groupings stay supported.
    expect(
      matcher.supports([Model.or(chargesAbove({ min: 1 }), opaque({})) as any])
    ).toBe(false);
    expect(matcher.supports([Model.not(opaque({})) as any])).toBe(false);
    expect(
      matcher.supports([
        Model.or(chargesAbove({ min: 1 }), chargesAbove({ min: 2 })) as any,
      ])
    ).toBe(true);
  });

  test("a configured override wins over the definition's matches", () => {
    const inverted = Matcher.create({
      conditions: {
        custom: { "test.chargesAbove": (row, args: any) => !(Number(row.charges_count) > args.min) },
      },
    });
    const row = { charges_count: 10 };
    expect(inverted.evaluate(chargesAbove({ min: 5 }) as any, row)).toBe(false);
    expect(Matcher.create().evaluate(chargesAbove({ min: 5 }) as any, row)).toBe(true);
  });

  test("an override also evaluates a bare rehydrated condition (no definition)", () => {
    const rehydrated = JSON.parse(
      JSON.stringify(chargesAbove({ min: 5 }))
    ) as any;
    expect(Matcher.create().supports([rehydrated])).toBe(false);
    const configured = Matcher.create({
      conditions: {
        custom: {
          "test.chargesAbove": (row, args: any) => Number(row.charges_count) > args.min,
        },
      },
    });
    expect(configured.supports([rehydrated])).toBe(true);
    expect(configured.evaluate(rehydrated, { charges_count: 10 })).toBe(true);
  });

  test("derived preload serving works through matches — no second query", async () => {
    const fake = new FakeAdapter(seed());
    const [user] = await CustomUser.on(fake)
      .where({ id: 1 })
      .includes({ paymentMethods: {} })
      .all();
    const before = fake.calls.length;
    const above = user!.paymentMethods.above();
    expect(Array.isArray(above)).toBe(true);
    expect((above as any[]).map((pm) => pm.id)).toEqual([1]);
    expect(fake.calls.length).toBe(before);
  });

  test("one opaque entry poisons a mixed derived chain", async () => {
    const fake = new FakeAdapter(seed());
    const [user] = await CustomUser.on(fake)
      .where({ id: 1 })
      .includes({ paymentMethods: {} })
      .all();
    // `above` alone derives through its matches (previous test); adding the
    // matches-less `weird` poisons the whole chain — the runtime filters by
    // the chain's FULL conditions, so the access degrades to a lazy query.
    const mixed = user!.paymentMethods.above().weird();
    expect(Array.isArray(mixed)).toBe(false);
    await expect(mixed as any).rejects.toThrow(/no in-memory semantics/);
  });

  test("derived serving degrades to a lazy query without matches", async () => {
    const fake = new FakeAdapter(seed());
    const [user] = await CustomUser.on(fake)
      .where({ id: 1 })
      .includes({ paymentMethods: {} })
      .all();
    const weird = user!.paymentMethods.weird();
    // Not served — a lazy relation, not the loaded array...
    expect(Array.isArray(weird)).toBe(false);
    // ...and the lazy query reaches FakeAdapter, whose matcher then refuses
    // the opaque condition loudly (an SQL adapter would compile it instead).
    await expect(weird as any).rejects.toThrow(/no in-memory semantics/);
  });

  test("Orm.configure({ matcher }) restores derived serving for an opaque custom", async () => {
    Orm.configure({
      matcher: {
        conditions: { custom: { "test.opaque": () => true } },
      },
    });
    const fake = new FakeAdapter(seed());
    const [user] = await CustomUser.on(fake)
      .where({ id: 1 })
      .includes({ paymentMethods: {} })
      .all();
    const before = fake.calls.length;
    // The TYPE stays lazy — opacity is static (the definition has no
    // `matches`), and a runtime-configured override can't be seen by types.
    // Types-lazier-than-runtime is the sound direction: awaiting the
    // actually-synchronous value works; these pins reach through it.
    const weird = user!.paymentMethods.weird();
    expect(Array.isArray(weird)).toBe(true);
    expect((weird as unknown as any[]).map((pm) => pm.id).sort()).toEqual([1, 2, 3]);
    expect(fake.calls.length).toBe(before);
  });
});
