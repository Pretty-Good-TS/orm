import UFunction from "./UFunction.mts";
import UObject from "./UObject.mts";

namespace UProxy {
  export const get = <Key extends UObject.Key, R>(
    keys: readonly Key[],
    receive: (key: Key) => R,
  ) =>
    new Proxy({} as Record<Key, R>, {
      get(target, p) {
        if (keys.includes(p as Key))
          return (target[p as Key] ??= receive(p as Key));
      },
    });

  export type PathProxy<Args extends any[], Result> = {
    [K in UObject.Key]: ((...args: Args) => Result) & PathProxy<Args, Result>;
  };

  export const createPathProxy = <Args extends any[], Result>(
    handler: (path: UObject.Key[]) => (...args: Args) => Result,
  ): PathProxy<Args, Result> => {
    return (function next(path: UObject.Key[] = []) {
      return new Proxy(UFunction.noop, {
        get(_, p) {
          return next([...path, p]);
        },
        apply(_, __, args) {
          // @ts-expect-error
          return handler(path)(...args);
        },
      });
    })() as any;
  };

  export function deepShim<Obj extends UObject.Any>(
    obj: Obj,
    shim: (original: UFunction.Any, path: UObject.Key[]) => UFunction.Any,
  ): Obj {
    return (function next(
      current = obj,
      // Track path for better error messages
      path: UObject.Key[] = [],
    ) {
      return new Proxy(
        // Allows native error to be shown if current is not a function
        typeof current === "function" ? () => {} : {},
        {
          get(_, p): any {
            const field = (current as any)[p];

            return field && next((current as any)[p], [...path, p]);
          },
          apply(_, __, args) {
            if (typeof current !== "function")
              throw new Error(`<object>.${path.join(".")} is not a function`);

            const res = shim(current as UFunction.Any, path);
            if (!res)
              throw new Error(
                "UProxy.deepShim: `shim` (2nd argument) must return a function.",
              );
            return res(...args);
          },
          has(_, p) {
            return p in current;
          },
        },
      ) as any;
    })();
  }

  deepShim.lazy = <Obj extends UObject.Any>(
    access: () => Obj,
    shim: (original: UFunction.Any, path: UObject.Key[]) => UFunction.Any,
  ) => {
    return (function next(current = access, path: UObject.Key[] = []) {
      return new Proxy(current, {
        get(_, p) {
          return next(() => {
            const parent = current();
            if (parent == null)
              throw new Error(
                `Cannot read property of undefined at path \`${path.join(".")}\` (reading "${String(p)}")`,
              );
            return (parent as any)[p];
          }, [...path, p]);
        },
        apply(_, __, args) {
          const fn = current();
          if (typeof fn !== "function")
            throw new Error(
              `Attempted to call non-function at path \`${path.join(".")}\``,
            );

          const res = shim(fn as UFunction.Any, path);
          if (!res)
            throw new Error(
              "UProxy.deepShim.lazy: `shim` (2nd argument) must return a function.",
            );
          return res(...args);
        },
      });
    })();
  };

  export function pick<Obj extends UObject.Any, Properties extends keyof Obj>(
    target: Obj,
    properties: Properties[],
  ): Pick<Obj, Properties> {
    return new Proxy(target, {
      get(_, p: any) {
        if (!properties.includes(p))
          throw new Error(`Property ${p} inaccessible.`);
        return (target as any)[p];
      },
    });
  }

  // Include `[UProxy.merge.excludeKeys]: true` in target or source to include
  // it's keys from spreading. This is useful when lazy loading data should not
  // be evaluated when spreading, such as associations.
  declare const excludeKeys: unique symbol;
  merge.excludeKeys = Symbol("excludeKeys") as typeof excludeKeys;
  namespace merge {
    export type Result<
      Target extends UObject.Any | undefined,
      Source extends UObject.Any | undefined,
    > = (undefined extends Extract<Target, undefined>
      ? Partial<Target>
      : Target) &
      (undefined extends Extract<Source, undefined> ? Partial<Source> : Source);
  }
  export function merge<
    Target extends UObject.Any | undefined,
    Source extends UObject.Any | undefined,
  >(target: Target, source: Source, _this?: any): merge.Result<Target, Source> {
    if (!target) return source as any;
    if (!source) return target as any;

    const isFn = UFunction.is(target) || UFunction.is(source);
    const isArray = Array.isArray(target) || Array.isArray(source);

    return new Proxy(
      (() => {
        // Array.isArray bypasses proxy traps, must use actual array as target when applicable
        if (isArray) return [];
        // apply proxy trap only applies when target is a function
        if (isFn) return () => {};
        return {};
      })(),
      {
        get(_, p) {
          if (p === merge.excludeKeys) return;

          const targetField = (target as any)[p];
          const sourceField = (source as any)[p];

          if (
            targetField &&
            (typeof targetField === "object" ||
              typeof targetField === "function")
          ) {
            return merge(
              targetField,
              sourceField,
              typeof sourceField === "function" ? source : target,
            );
          }
          return p in source ? sourceField : targetField;
        },
        set(_, p, value) {
          if (Object.getOwnPropertyDescriptor(source, p)?.set)
            return Reflect.set(source, p, value);
          return Reflect.set(target, p, value);
        },
        apply(_, __, args) {
          if (typeof source === "function") return source.apply(_this, args);
          return (target as any).apply(_this, args);
        },
        construct(_, args) {
          try {
            return new (target as any)(...args);
          } catch (e) {
            return new (source as any)(...args);
          }
        },
        has(_, p) {
          return p in source || p in target;
        },
        ownKeys() {
          const excludeKeys = (subject: UObject.Any) =>
            merge.excludeKeys in subject && subject[merge.excludeKeys];

          // TODO: Use UArray.dedupe after namespace transformer, will allow for
          // circular dependencies between namespaces
          return [
            ...new Set([
              ...(excludeKeys(target) ? [] : Reflect.ownKeys(target)),
              ...(excludeKeys(source) ? [] : Reflect.ownKeys(source)),
            ]),
          ];
        },
        getOwnPropertyDescriptor(_, p) {
          // TODO: Getter from one and setter from the other can be merged
          return {
            ...Reflect.getOwnPropertyDescriptor(
              p in source ? source : target,
              p,
            ),
            // We can only forward this field if target has property
            configurable: true,
          };
        },
        getPrototypeOf() {
          // Choose target only if it's an instance of a subclass of source. We
          // want to favor the more specific constructor
          if (
            UObject.is(source) &&
            UObject.is(target) &&
            (!source.constructor || target instanceof source.constructor)
          )
            return Object.getPrototypeOf(target);

          return Object.getPrototypeOf(source);
        },
      },
    ) as any;
  }
}

export default UProxy;
