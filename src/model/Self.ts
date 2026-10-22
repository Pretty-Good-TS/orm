// The token `Model.self` is: "the model being defined", for the two column
// sites that may name a model by class thunk but cannot name their own
// class (a class in its own base expression is TS2506 under any spelling):
// `Column.foreignKey(Model.self)` and the targets of
// `Column.PolymorphicRef.columns(names, () => [Model.self, Other])`.
// `define` rewrites the tag sentinel to the model's own id tag; the
// association substitutes the owner class when it resolves targets.
declare const selfKey: unique symbol;
export type Self = { readonly [selfKey]: "orm/self" };

export const self: Self = Object.freeze({ "~orm.self": true }) as unknown as Self;

export const isSelf = (value: unknown): value is Self => value === self;
