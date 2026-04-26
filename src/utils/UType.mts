declare namespace UType {
  type Narrow<T, NarrowTo> = T extends infer R extends NarrowTo ? R : never;
  type Default<T, Default> = T extends never ? Default : T;

  type ReplaceDeep<T, Target, Replacement> = T extends Target
    ? Replacement
    : { [Key in keyof T]: ReplaceDeep<T[Key], Target, Replacement> };

  type Nested<Value> = Value extends Nested.Children
    ? Nested<Value>
    : { [Key in keyof Value]: Nested<Value[Key]> };
  namespace Nested {
    type Children = typeof NestedChildren;
  }
  type IsAny<T> = 0 extends 1 & T ? true : false;
}
declare const NestedChildren: unique symbol;

export default UType;
