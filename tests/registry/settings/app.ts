import { Model, Orm, Preload } from "../../../src/index.js";
import { PaymentMethod, User } from "../../helpers/models.js";

// The `settings` channel — the second use of the declaration-merge pattern
// after the adapter: a type-affecting setting the loadedness machinery must
// see. `matcher: { enabled: false }` turns DERIVED preload serving off
// program-wide ("never serve a subset the database didn't literally
// return"): derived chains type as promises, exact-identity and
// full-set-bare accesses stay synchronous — mirroring exactly what the
// runtime flag does (tests/runtime/matcher-enabled.test.ts).

declare module "../../../src/index.js" {
  interface Registry {
    settings: { matcher: { enabled: false } };
  }
}

// ---- the coherence check: the promise is checked where it is made -------

// The configure field is typed as the REGISTERED literal, so a runtime
// value that would make loadedness types lie in the crash direction
// (runtime-lazier-than-types) cannot compile.
Orm.configure({ matcher: { enabled: false } });
// @ts-expect-error — contradicting the registered setting fails here
Orm.configure({ matcher: { enabled: true } });

// ---- loadedness, flipped -------------------------------------------------

declare const full: Model.RecordType<User, { paymentMethods: {} }>;

// a full-set bare access never used the matcher: still synchronous
void full.paymentMethods.length;
// @ts-expect-error — a derived chain types as a lazy query now
void full.paymentMethods.cards()[0];
// the aggregate fold over a derived subset is gated the same way (on this
// accepting form the unserved verb is the union; a query result would be
// precisely the dual)
const lazyCount: number | Orm.EffectPromise<number, Orm.ReadError, never> =
  full.paymentMethods.cards().count();
void lazyCount;
// @ts-expect-error — not served, so never a plain number
const servedCount: number = full.paymentMethods.cards().count();
void servedCount;

declare const exact: Model.RecordType<
  User,
  { paymentMethods: typeof PaymentMethod.scopes.cards }
>;

// exact-identity serving carries zero divergence risk and stays on
void exact.paymentMethods.cards()[0];
// @ts-expect-error — extending the chain is derived: lazy
void exact.paymentMethods.cards().ok()[0];
// @ts-expect-error — the bare member is a larger set (existing rule)
void exact.paymentMethods[0];
// ...and the aggregate fold over the exact branch still folds in memory
const exactCount: number = exact.paymentMethods
  .cards()
  .count();
void exactCount;

// exact identity is scope name + LITERAL args
const cardBranch = PaymentMethod.scopes.byKind("card");
declare const byKindLoaded: Model.RecordType<
  User,
  { paymentMethods: typeof cardBranch }
>;
void byKindLoaded.paymentMethods.byKind("card")[0];
// @ts-expect-error — different args are a different set: derived, off
void byKindLoaded.paymentMethods.byKind("bank")[0];

// an and-loaded branch serves its set-equal chain in either order...
const andBranch = Model.and(PaymentMethod.scopes.cards, PaymentMethod.scopes.ok);
declare const andLoaded: Model.RecordType<
  User,
  { paymentMethods: typeof andBranch }
>;
void andLoaded.paymentMethods.cards().ok()[0];
void andLoaded.paymentMethods.ok().cards()[0];
// @ts-expect-error — ...but a bare prefix is a larger set: derived, off
void andLoaded.paymentMethods.cards()[0];

// an OR-load holds the union — it has no exact arm, so nothing serves
const orBranch = Model.or(PaymentMethod.scopes.cards, PaymentMethod.scopes.ok);
declare const orLoaded: Model.RecordType<
  User,
  { paymentMethods: typeof orBranch }
>;
// @ts-expect-error — matching one arm of the union is still derived
void orLoaded.paymentMethods.cards()[0];

// singular handles gate the same way
declare const withProfile: Model.RecordType<User, { profile: {} }>;
void withProfile.profile?.id; // full load: synchronous
// @ts-expect-error — a derived chain on a singular types as lazy now
void withProfile.profile?.withBio()?.id;

// ---- record-level demands (the serves phantom's exact channel) -----------

const demandsCards = (
  _u: Model.RecordType<User, { paymentMethods: typeof PaymentMethod.scopes.cards }>,
) => {};

// identity serves
demandsCards(exact);
// @ts-expect-error — with derived serving off, a full set no longer serves
// a scoped demand: only the identical branch does
demandsCards(full);

// an and-set demand: the identical load serves — as a SET (order-free)...
const demandsOkAndCards = (
  _u: Model.RecordType<User,
    {
      paymentMethods: Model.And<
        [typeof PaymentMethod.scopes.ok, typeof PaymentMethod.scopes.cards]
      >;
    }
  >,
) => {};
demandsOkAndCards(andLoaded);
// @ts-expect-error — ...and a single-scope load is a broader set: derived, off
demandsOkAndCards(exact);

// ---- aggregate demands ride the same gate -------------------------------

const cardsCount = Preload.aggregate(PaymentMethod, (p) => p.cards().count());
declare const cardsCountLoaded: Model.RecordType<
  User,
  { paymentMethods: typeof cardsCount }
>;
const demandsCardsCount = (
  _u: Model.RecordType<User, { paymentMethods: typeof cardsCount }>,
) => {};

// the identical demand serves, and so does the exact record branch it folds
demandsCardsCount(cardsCountLoaded);
demandsCardsCount(exact);
// @ts-expect-error — the full set would have to matcher-filter first: off
demandsCardsCount(full);

// an UNSCOPED demand needs no filtering, so the full-set fold still serves it
const bareCount = Preload.aggregate(PaymentMethod, (p) => p.count());
const demandsBareCount = (
  _u: Model.RecordType<User, { paymentMethods: typeof bareCount }>,
) => {};
demandsBareCount(full);
// @ts-expect-error — the scoped branch is a smaller set either way
demandsBareCount(exact);

export {};
