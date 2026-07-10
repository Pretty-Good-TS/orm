import { native as native_ } from "./Relation.js";
import type * as Relation_ from "./Relation.js";

/**
 * Condition authoring beyond the portable criteria grammar — its own public
 * namespace, like `Column`, `Association`, and `Preload` (used directly,
 * never forwarded through `Model`). The portable forms need no vocabulary
 * of their own — criteria objects and `Model.or`/`Model.and` compose them —
 * so what lives here are the doors OUT of that grammar. Today: `native`.
 * The designed `Condition.custom` door (named, package-distributable
 * conditions with per-adapter compilers) lands here when built — see
 * docs/partially-implemented/native-escape-hatch.md.
 */
namespace Condition {
  // The re-export carries an explicit `typeof` annotation so declaration
  // emit names the alias instead of expanding types that reach
  // non-exported internals (same rule as Model.ts).

  /** A forwarded native predicate — a condition written against the
   * REGISTERED adapter's own query builder, riding inside an otherwise
   * portable query: `q.where(Condition.native("payment_methods", (eb, sql)
   * => ...))`. Raw SQL enters through the adapter's surface (the kysely
   * adapter passes its `sql` template tag), never as a core IR kind — so it
   * exists exactly when the adapter provides it. Opaque and non-portable by
   * design; see Relation.native. */
  export const native: typeof native_ = native_;

  /** What `Condition.native` returns: a WhereExpr carrying the table it was
   * written against as a covariant phantom, checked against the relation's
   * table at `where`. (`Condition.custom(...)` returns `Condition.Custom`
   * when built — same rule: `Condition.x` constructs a `Condition.X`.) */
  export type Native<T extends string> = Relation_.NativeWhereExpr<T>;
}

export { Condition };
export default Condition;
