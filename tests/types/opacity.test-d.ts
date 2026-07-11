import type { SqlBool } from "kysely";
import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import type { OpaqueWhereExpr } from "../../src/model/Relation.js";

// The type half of opacity (native-escape-hatch.md, "Opacity: the shared
// machinery"): a scope whose body the matcher cannot evaluate loses DERIVED
// preload serving statically — the access-path matrix as type pins. The
// runtime half (Matcher.supports degrade) is pinned in
// tests/runtime/{native,custom-conditions}.test.ts.

const opaqueCond = Condition.custom("opacity.opaque")<{ min: number }>();
const clearCond = Condition.custom("opacity.clear")<{ min: number }>({
  matches: (row, { min }) => (row.charges_count as number) > min,
});

class OUser extends Model.define("OUser", "users", {
  id: Column.Number,
  email: Column.String,
}).base() {
  methods = Association.hasMany(OMethod);
  profile = Association.hasOne(OProfile);
}

class OMethod extends Model.define("OMethod", "payment_methods", {
  id: Column.Number,
  userId: Column.Number,
  kind: Column.Literal("card", "bank"),
  chargesCount: Column.Number,
})
  .scope({
    cards: (q) => q.where({ kind: "card" }),
    banks: (q) => q.where({ kind: "bank" }),
    // opaque, all four authoring routes:
    heavy: (q) =>
      q.where(
        Condition.native(
          "payment_methods",
          (_eb, sql) => sql<SqlBool>`charges_count > ${5}`,
        ),
      ),
    weird: (q) => q.where(opaqueCond({ min: 3 })),
    viaOr: (q) =>
      q.where(() =>
        Model.or(
          clearCond({ min: 1 }),
          Condition.native("payment_methods", (eb) =>
            eb("charges_count", ">", 1),
          ),
        ),
      ),
    // transparent: matches travels with the definition
    clear: (q) => q.where(clearCond({ min: 3 })),
  })
  // composition chains EARLIER-block scopes; opacity rides along
  .scope({
    composed: (q) => q.heavy().where({ kind: "card" }),
  })
  .base() {
  user = Association.belongsTo(OUser);
}

class OProfile extends Model.define("OProfile", "profiles", {
  id: Column.Number,
  userId: Column.Number,
  bio: Column.Nullable(Column.String),
})
  .scope({
    strange: (q) => q.where(opaqueCond({ min: 1 })),
  })
  .base() {
  user = Association.belongsTo(OUser, { inverse: (u) => u.profile });
}

describe("condition-level opacity brands", () => {
  test("native and matches-less customs are opaque; matches-carrying customs are not", () => {
    expectTypeOf(
      Condition.native("payment_methods", (eb) => eb("charges_count", ">", 1)),
    ).toMatchTypeOf<OpaqueWhereExpr>();
    expectTypeOf(opaqueCond({ min: 1 })).toMatchTypeOf<OpaqueWhereExpr>();
    expectTypeOf(clearCond({ min: 1 })).not.toMatchTypeOf<OpaqueWhereExpr>();
  });

  test("combinators propagate the brand; transparent combinations stay clean", () => {
    expectTypeOf(
      Model.or(clearCond({ min: 1 }), opaqueCond({ min: 2 })),
    ).toMatchTypeOf<OpaqueWhereExpr>();
    expectTypeOf(Model.not(opaqueCond({ min: 1 }))).toMatchTypeOf<OpaqueWhereExpr>();
    expectTypeOf(
      Model.or(clearCond({ min: 1 }), clearCond({ min: 2 })),
    ).not.toMatchTypeOf<OpaqueWhereExpr>();
    expectTypeOf(Model.not(clearCond({ min: 1 }))).not.toMatchTypeOf<OpaqueWhereExpr>();
  });

  test("exists filters propagate an opaque nested build (and only then)", () => {
    void OUser.where((u) => {
      const viaOpaque = u.methods.some(() => opaqueCond({ min: 1 }));
      expectTypeOf(viaOpaque).toMatchTypeOf<OpaqueWhereExpr>();
      const viaClear = u.methods.some((m) => m.kind.eq("card"));
      expectTypeOf(viaClear).not.toMatchTypeOf<OpaqueWhereExpr>();
      // an opaque scope expression as the filter carries its own flag
      const viaExpr = u.methods.none(OMethod.scopes.weird);
      expectTypeOf(viaExpr).toMatchTypeOf<OpaqueWhereExpr>();
      return viaClear;
    });
  });
});

describe("the access-path matrix (derived serving lost, identity kept)", () => {
  test("full-set load: bare and transparent chains serve; opaque chains go lazy", async () => {
    const u = (await OUser.includes({ methods: {} }).first())!;
    void u.methods[0]; // bare full set: no matcher involved
    void u.methods.cards()[0]; // transparent derived chain: matcher-filter

    const viaNative = u.methods.heavy();
    // @ts-expect-error — opaque scope: derived serving degrades to a lazy query
    void viaNative[0];
    expectTypeOf(await viaNative).toMatchTypeOf<{ id: number }[]>();

    // @ts-expect-error — matches-less custom is opaque, statically
    void u.methods.weird()[0];
    // @ts-expect-error — opacity through Model.or in the body
    void u.methods.viaOr()[0];
    // @ts-expect-error — opacity through scope COMPOSITION
    void u.methods.composed()[0];
    // matches travels with the definition: derived serving just works
    void u.methods.clear()[0];

    // one opaque entry poisons a MIXED chain (the runtime filters by the
    // chain's full conditions)
    // @ts-expect-error — cards is transparent, heavy poisons the path
    void u.methods.cards().heavy()[0];

    // aggregate fold rides the same gate: transparent folds, opaque stays lazy
    expectTypeOf(u.methods.cards().count()).toEqualTypeOf<
      Model.Aggregate.Loaded<number>
    >();
    expectTypeOf(u.methods.heavy().count()).toEqualTypeOf<Promise<number>>();
  });

  test("exact-identity serving of an opaque branch is untouched", async () => {
    const u = (await OUser.includes({ methods: OMethod.scopes.heavy }).first())!;
    // the database already filtered this set; identity proves the demand
    void u.methods.heavy()[0];
    expectTypeOf(u.methods.heavy().count()).toEqualTypeOf<
      Model.Aggregate.Loaded<number>
    >();
    // @ts-expect-error — the bare member is a LARGER set (existing rule)
    void u.methods[0];
    // @ts-expect-error — extending the chain is DERIVED; the opaque entry poisons it
    void u.methods.heavy().cards()[0];
    // @ts-expect-error — a different chain was never loaded
    void u.methods.cards()[0];
  });

  test("singular handles gate the same way", async () => {
    const u = (await OUser.includes({ profile: {} }).first())!;
    void u.profile?.id; // full load: synchronous
    const strange = u.profile?.strange();
    // @ts-expect-error — opaque derived chain on a singular: lazy
    void strange?.id;
  });
});

describe("record-level demands (the serves phantom's exact channel)", () => {
  const demandsWeird = (
    _u: Model.RecordType<OUser, { methods: typeof OMethod.scopes.weird }>,
  ) => {};
  const demandsCards = (
    _u: Model.RecordType<OUser, { methods: typeof OMethod.scopes.cards }>,
  ) => {};
  const demandsWeirdAndCards = (
    _u: Model.RecordType<
      OUser,
      {
        methods: Model.And<
          [typeof OMethod.scopes.weird, typeof OMethod.scopes.cards]
        >;
      }
    >,
  ) => {};
  const demandsCardsAndBanks = (
    _u: Model.RecordType<
      OUser,
      {
        methods: Model.And<
          [typeof OMethod.scopes.cards, typeof OMethod.scopes.banks]
        >;
      }
    >,
  ) => {};

  test("an opaque demand is served by identity only", async () => {
    const exact = (await OUser.includes({ methods: OMethod.scopes.weird }).first())!;
    demandsWeird(exact); // identical branch: serves

    const full = (await OUser.includes({ methods: {} }).first())!;
    demandsCards(full); // transparent demand: a full set serves it (derived)
    // @ts-expect-error — a full set cannot serve an opaque demand (derived only)
    demandsWeird(full);

    const cardsLoaded = (await OUser.includes({
      methods: OMethod.scopes.cards,
    }).first())!;
    // @ts-expect-error — a different branch never serves
    demandsWeird(cardsLoaded);
  });

  test("width subtyping (the derived rule) is poisoned for opaque demands", async () => {
    const cardsLoaded = (await OUser.includes({
      methods: OMethod.scopes.cards,
    }).first())!;
    // transparent: loading FEWER scopes is a broader set; filtering serves
    demandsCardsAndBanks(cardsLoaded);

    const weirdLoaded = (await OUser.includes({
      methods: OMethod.scopes.weird,
    }).first())!;
    // @ts-expect-error — serving [weird ∧ cards] from [weird] rows means
    // evaluating the demand's full conditions — opaque, only identity serves
    demandsWeirdAndCards(weirdLoaded);
  });
});
