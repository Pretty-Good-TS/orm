/** The key a relation keeps its built-up state under. Its own module so
 * `Association` can recognise a relation handed to `hasOne` as a target
 * (has-one-query-target.md) without importing `Relation`, which imports
 * `Association`. */
export const relState: unique symbol = Symbol("orm.relation.state");

const discarded = Symbol("orm.relation.discarded");

/** What a model's query statics return while a record (not the reflection
 * instance) is being constructed (`Reflect_.discarding`): an inert value
 * that chains like a relation and builds nothing. A query written as a
 * hasOne target sits in a field initializer, which runs for every record;
 * only the reflection instance's descriptor is ever read, so every other
 * run would build a relation to throw it away. */
export const discardedRelation: unknown = new Proxy(function () {}, {
  get: (_target, key) =>
    key === discarded ? true : typeof key === "symbol" || key === "then" ? undefined : discardedRelation,
  apply: () => discardedRelation,
});

export const isDiscardedRelation = (value: unknown): boolean =>
  typeof value === "function" && (value as { [discarded]?: true })[discarded] === true;
