import { Schema } from "effect";
import Column from "../model/Column.js";
import Derivation from "../model/Derivation.js";
import Derived from "./Derived.js";
import JsonText from "./JsonText.js";

// The json vocabulary shared by the column (its wire encoder), the
// polymorphic json layout, and applications writing json outside the ORM:
// one canonical text form, so a byte-comparing dialect sees equal bytes for
// equal values (json.md "Equality by dialect"). The VALUE type is effect's
// own `Schema.Json`; this namespace adds no type of its own.
namespace Json {
  /** Canonical JSON text: keys sorted recursively, arrays in order, no
   * whitespace, after a refusal scan of anything `JSON.stringify` would
   * silently alter (JsonText.canonical). */
  export const canonical = JsonText.canonical;

  // The public carriers of core's json derivations: what an adapter binds
  // against (`KyselyAdapter.Derivation.define(Json.at, ...)`) and what is
  // applied to a json ref. The definitions live in query/Derived.ts beside
  // the built-in registry. Each carrier is built on first access:
  // Derivation.ts reaches this module through Relation.ts, so a top-level
  // call would run before `Derivation` has evaluated when that module is
  // the entry.
  const lazily = <T>(build: () => T): (() => T) => {
    let built: { readonly value: T } | undefined;
    return () => (built ??= { value: build() }).value;
  };
  const input = lazily(() => [Column.Json(Schema.Json)]);
  type Input = Column.Branded<unknown, "json">;
  type Predicate<Args> = Derivation.Defined<Args, Input, typeof Column.Boolean>;

  /** The scalar at a path, and the plain door for a freeform column:
   * `Json.at.output(Column.Int32)(r.data, { path })`. Pending (its output is
   * named at the use); the typed-path sugar on a json ref is the other
   * route to the same node. */
  export type At = Derivation.Pending<{ readonly path: readonly (string | number)[] }, Input>;
  export declare const at: At;

  /** `orm.json.contains`, jsonb `@>`: a derived boolean over a json ref, the
   * needle as canonical text (`Json.contains(r.data, { value })`). NULL over
   * a NULL column. As a filter, `r.data.contains(needle)` encodes the
   * needle through the column. */
  export type Contains = Predicate<{ readonly value: string }>;
  export declare const contains: Contains;

  /** `orm.json.has`, jsonb `?`: a derived boolean over a json ref, true when
   * the key is a top-level object key, a string element of an array, or the
   * string scalar itself (`Json.has(r.data, { key })`). NULL over a NULL
   * column. As a filter, `r.data.has(key)`. */
  export type Has = Predicate<{ readonly key: string }>;
  export declare const has: Has;

  const carriers = {
    at: lazily((): At => Derivation.pending(Derived.at, input())),
    contains: lazily(
      (): Contains => Derivation.pending<{ readonly value: string }, Input>(Derived.jsonContains, input()).output(Column.Boolean),
    ),
    has: lazily(
      (): Has => Derivation.pending<{ readonly key: string }, Input>(Derived.jsonHas, input()).output(Column.Boolean),
    ),
  };
  for (const [name, get] of Object.entries(carriers))
    Object.defineProperty(Json, name, { enumerable: true, get });
}

export default Json;
