import UArray from "./UArray.mts";

type Class = abstract new (...args: any) => any;

namespace Class {
  export const allPropertyNames = <C extends Class>(
    cls: C,
  ): (keyof InstanceType<C>)[] =>
    !cls.prototype || cls.prototype === Object.prototype
      ? []
      : UArray.dedupe(
          Object.getOwnPropertyNames(cls.prototype),
          allPropertyNames(Object.getPrototypeOf(cls)),
        );

  export const allPropertyDescriptors = <C extends Class>(
    cls: C,
  ): ReturnType<typeof Object.getOwnPropertyDescriptors<InstanceType<C>>> =>
    !cls.prototype || cls.prototype === Object.prototype
      ? ({} as any)
      : ({
          ...Object.getOwnPropertyDescriptors(
            allPropertyDescriptors(Object.getPrototypeOf(cls)),
          ),
          ...Object.getOwnPropertyDescriptors(cls.prototype),
        } as any);

  export const allMethods = (cls: Class) =>
    Object.entries(allPropertyDescriptors(cls)).flatMap(([key, { value }]) =>
      typeof value === "function" ? key : [],
    );
}

export default Class;
