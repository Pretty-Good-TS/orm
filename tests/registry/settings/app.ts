import { Model, Orm } from "../../../src/index.js";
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
// the aggregate fold over a derived subset is gated the same way
const lazyCount: Promise<number> = full.paymentMethods.cards().count();
void lazyCount;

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

// ---- record-level demands (the serves phantom's exact channel) -----------

const demandsCards = (
  _u: Model.RecordType<User, { paymentMethods: typeof PaymentMethod.scopes.cards }>,
) => {};

// identity serves
demandsCards(exact);
// @ts-expect-error — with derived serving off, a full set no longer serves
// a scoped demand: only the identical branch does
demandsCards(full);

export {};
