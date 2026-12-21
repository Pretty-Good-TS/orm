import type { SqlBool } from "kysely";
import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import type { OpaqueWhereExpr } from "../../src/model/Relation.js";
import Orm from "../../src/Orm.js";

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
  id: Column.Int32,
  email: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        methods = Association.hasMany(OMethod, { inverse: (o) => o.user });
        profile = Association.hasOne(OProfile, { inverse: (o) => o.user });
      },
  )
  .base() {}

class OMethod extends Model.define("OMethod", "payment_methods", {
  id: Column.Int32,
  userId: Column.Int32,
  kind: Column.Literal("card", "bank"),
  chargesCount: Column.Int32,
})
  .associations(
    (Base) =>
      class extends Base {
        user = Association.belongsTo(OUser);
      },
  )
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
    // parameterized opaque: exact identity is name + LITERAL args
    weirdAtLeast: (q) => (min: number) => q.where(opaqueCond({ min })),
    // the documented `(refs: any) =>` body pattern — `any` must degrade
    // TRANSPARENT (the first cut's opaque overload matched it and spuriously
    // marked every such scope; the conditional distributes instead)
    viaAny: (q) => q.where((m: any) => m.chargesCount.gt(1)),
    // opacity is never gated on tagging (soundness cannot be opt-in): a
    // narrows-tagged scope with an opaque body marks like an untagged one
    tagged: Model.scope(
      (q) =>
        q.where({ kind: "card" }).where(
          Condition.native(
            "payment_methods",
            (_eb, sql) => sql<SqlBool>`charges_count > ${5}`,
          ),
        ),
      { narrows: { kind: "card" } },
    ),
  })
  // composition chains EARLIER-block scopes; opacity rides along
  .scope({
    composed: (q) => q.heavy().where({ kind: "card" }),
  })
  .base() {}

class OProfile extends Model.define("OProfile", "profiles", {
  id: Column.Int32,
  userId: Column.Int32,
  bio: Column.Nullable(Column.String),
})
  .associations(
    (Base) =>
      class extends Base {
        user = Association.belongsTo(OUser);
      },
  )
  .scope({
    strange: (q) => q.where(opaqueCond({ min: 1 })),
  })
  .base() {}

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
    expectTypeOf(
      Model.and(clearCond({ min: 1 }), opaqueCond({ min: 2 })),
    ).toMatchTypeOf<OpaqueWhereExpr>();
    expectTypeOf(Model.not(opaqueCond({ min: 1 }))).toMatchTypeOf<OpaqueWhereExpr>();
    // the brand survives explicit grouping — nesting keeps it
    expectTypeOf(
      Model.not(Model.or(clearCond({ min: 1 }), opaqueCond({ min: 2 }))),
    ).toMatchTypeOf<OpaqueWhereExpr>();
    expectTypeOf(
      Model.or(clearCond({ min: 1 }), clearCond({ min: 2 })),
    ).not.toMatchTypeOf<OpaqueWhereExpr>();
    expectTypeOf(
      Model.and(clearCond({ min: 1 }), clearCond({ min: 2 })),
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
      // a transparent one stays clean
      const clearExpr = u.methods.some(OMethod.scopes.cards);
      expectTypeOf(clearExpr).not.toMatchTypeOf<OpaqueWhereExpr>();
      // a combinator EXPRESSION filter is walked through its DNF — an opaque
      // call in either arm flags the whole existence condition
      const combined = u.methods.some(
        Model.or(OMethod.scopes.weird, OMethod.scopes.cards),
      );
      expectTypeOf(combined).toMatchTypeOf<OpaqueWhereExpr>();
      // `every` gates both filter forms the same way
      const viaEvery = u.methods.every(() => opaqueCond({ min: 1 }));
      expectTypeOf(viaEvery).toMatchTypeOf<OpaqueWhereExpr>();
      const viaEveryClear = u.methods.every((m) => m.kind.eq("card"));
      expectTypeOf(viaEveryClear).not.toMatchTypeOf<OpaqueWhereExpr>();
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
      number
    >();
    expectTypeOf(u.methods.heavy().count()).toEqualTypeOf<Orm.EffectPromise<number, Orm.ReadError, never>>();
  });

  test("exact-identity serving of an opaque branch is untouched", async () => {
    const u = (await OUser.includes({ methods: OMethod.scopes.heavy }).first())!;
    // the database already filtered this set; identity proves the demand
    void u.methods.heavy()[0];
    expectTypeOf(u.methods.heavy().count()).toEqualTypeOf<
      number
    >();
    // @ts-expect-error — the bare member is a LARGER set (existing rule)
    void u.methods[0];
    // @ts-expect-error — extending the chain is DERIVED; the opaque entry poisons it
    void u.methods.heavy().cards()[0];
    // @ts-expect-error — a different chain was never loaded
    void u.methods.cards()[0];
  });

  test("`any`-typed builder bodies degrade transparent; tagging changes nothing", async () => {
    const u = (await OUser.includes({ methods: {} }).first())!;
    // R = any distributes BuildOpaqueN to a union whose key set drops the
    // mark — never spuriously opaque; the runtime probe stays authoritative
    void u.methods.viaAny()[0];
    // @ts-expect-error — a narrows-TAGGED scope with an opaque body still marks
    void u.methods.tagged()[0];
    // ...while its declared narrowing is intact on the lazy result
    expectTypeOf((await u.methods.tagged())[0]!.kind).toEqualTypeOf<Column.Branded<"card", "text">>();
  });

  test("exact identity is scope name + LITERAL args", async () => {
    const u = (await OUser.includes({
      methods: OMethod.scopes.weirdAtLeast(5),
    }).first())!;
    void u.methods.weirdAtLeast(5)[0];
    // @ts-expect-error — different args are a different set, and the opaque
    // chain has no derived arm
    void u.methods.weirdAtLeast(6)[0];
  });

  test("an and-loaded opaque branch serves its set-equal chain, order-free", async () => {
    const u = (await OUser.includes({
      methods: Model.and(OMethod.scopes.weird, OMethod.scopes.cards),
    }).first())!;
    void u.methods.weird().cards()[0];
    void u.methods.cards().weird()[0]; // set semantics: either call order
    // the aggregate fold rides the exact arm too
    expectTypeOf(u.methods.cards().weird().count()).toEqualTypeOf<
      number
    >();
    // @ts-expect-error — a bare prefix is a LARGER set; the opaque entry
    // poisons the derived path that could otherwise re-filter
    void u.methods.weird()[0];
    // @ts-expect-error — extending past the set is derived again
    void u.methods.weird().cards().banks()[0];
  });

  test("an OR-loaded branch has no exact arm; transparent chains still derive", async () => {
    const u = (await OUser.includes({
      methods: Model.or(OMethod.scopes.weird, OMethod.scopes.cards),
    }).first())!;
    // the union contains every `cards` row and the chain is transparent, so
    // the matcher filters them out of the stored rows
    void u.methods.cards()[0];
    // @ts-expect-error — the union is not `weird` (no exact arm), and the
    // opaque chain has no derived arm
    void u.methods.weird()[0];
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
    _u: Model.RecordType<OUser,
      {
        methods: Model.And<
          [typeof OMethod.scopes.weird, typeof OMethod.scopes.cards]
        >;
      }
    >,
  ) => {};
  const demandsCardsAndBanks = (
    _u: Model.RecordType<OUser,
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

  test("an and-set demand is served by the identical load — order-free", async () => {
    const andLoaded = (await OUser.includes({
      methods: Model.and(OMethod.scopes.weird, OMethod.scopes.cards),
    }).first())!;
    demandsWeirdAndCards(andLoaded);
    // SET equality, not tuple equality: the flipped demand serves too (the
    // exact channel's alias is parameterized by the folded branch + size,
    // never the raw and-set tuple — a tuple parameter made this positional)
    const demandsCardsAndWeird = (
      _u: Model.RecordType<OUser,
        {
          methods: Model.And<
            [typeof OMethod.scopes.cards, typeof OMethod.scopes.weird]
          >;
        }
      >,
    ) => {};
    demandsCardsAndWeird(andLoaded);

    const orLoaded = (await OUser.includes({
      methods: Model.or(OMethod.scopes.weird, OMethod.scopes.cards),
    }).first())!;
    // @ts-expect-error — an OR-load holds the union; it has no exact arm
    demandsWeird(orLoaded);
  });
});
