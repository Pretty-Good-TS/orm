import { Record, RecordTuple } from "record-tuple";

import Chainable from "./Chainable.mts";
import UBoolean from "./UBoolean.mts";
import UFunction from "./UFunction.mts";
import UPromise from "./UPromise.mts";
import UProxy from "./UProxy.mts";
import UTuple from "./UTuple.mts";
import UType from "./UType.mts";

declare global {
  interface ObjectConstructor {
    // Using Union.ToIntersection<T[number]> will resolve to unknown when
    // passing arguments with generic types, use UTuple.IntersectItems instead
    assign<T extends [any, ...any[]]>(...args: T): UTuple.IntersectItems<T>;

    keys<Obj extends UObject.Any>(
      obj: Obj,
    ): `${Exclude<UObject.Key.OfUnion<Obj>, symbol>}`[];
    values<Obj extends UObject.Any>(obj: Obj): UObject.Value<Obj>[];
    entries<Obj extends UObject.Any>(obj: Obj): UObject.Entry.FromNative<Obj>[];
    fromEntries<const Entry extends readonly [key: UObject.Key, value?: any]>(
      entries: Iterable<Entry>,
    ): UObject.FromEntryUnion<Entry>;
  }
}

namespace UObject {
  export type Any =
    | Record<Key, any>
    | Record<string, any>
    | Record<number, any>
    | Record<symbol, any>;
  export type Empty = Record<Key, never>;
  export type Key = PropertyKey;

  export namespace Key {
    export type OfUnion<T> = T extends T ? keyof T : never;

    export type FilterByEntry<
      Obj extends Any,
      MatchEntry extends [Key, any],
    > = keyof Filter<Obj, MatchEntry>;

    export type ForValue<
      Obj extends Any,
      Value extends UObject.Value<Obj>,
    > = UObject.Value<{
      [Key in keyof Obj]: Obj[Key] extends Value ? Key : never;
    }>;
  }
  export type Value<Obj extends Any> = Obj[keyof Obj];
  export namespace Value {
    export type OfUnion<
      Obj extends Any,
      Key extends Key.OfUnion<Obj> = Key.OfUnion<Obj>,
    > = Value<{
      [K in Key]: Extract<Obj, { [_ in K]: any }>[K];
    }>;
  }

  export type Entry<Obj extends Any> = Value<{
    [Key in Key.OfUnion<Obj>]: [Key, Extract<Obj, Any>[Key]];
  }>;
  export namespace Entry {
    // From native Object.entries
    export type FromNative<Obj extends Any> = Value<{
      [Key in Key.OfUnion<Obj>]: Key extends symbol
        ? never
        : [`${Exclude<Key, symbol>}`, Extract<Obj, Any>[Key]];
    }>;
  }

  export type Filter<Obj extends Any, MatchEntry extends [Key, any]> = {
    [Key in keyof Obj as [Key, Obj[Key]] extends MatchEntry
      ? Key
      : never]: Obj[Key];
  };

  export type GetFromUnion<
    Obj extends Any,
    Key extends Key.OfUnion<Obj>,
  > = Obj extends { [_ in Key]: infer T } ? T : never;

  // For when you need an object instead of an interface, usually to fulfill
  // index signature
  export type Resolve<Obj extends Any> = {
    [Key in keyof Obj]: Obj[Key];
  };

  export namespace Pick {
    export type FromUnion<
      Obj extends Any,
      K extends Key.OfUnion<Obj> | (string & {}),
    > = Obj extends Obj
      ? {
          [Key in K as Key extends keyof Obj ? Key : never]: Obj[UType.Narrow<
            Key,
            keyof Obj
          >];
        }
      : never;
  }
  export const pick = <Obj extends Any, Key extends UObject.Key.OfUnion<Obj>>(
    obj: Obj,
    keys: readonly Key[],
  ): Pick.FromUnion<Obj, Key> => {
    const keySet = new Set(keys);
    return transform(obj, (entry) =>
      keySet.has(entry[0] as Key) ? entry : undefined,
    ) as any;
  };

  export const has = <Obj extends Any, K extends Key.OfUnion<Obj>>(
    obj: Obj,
    key: K,
  ): obj is UType.Narrow<RequiredBy<Obj, K>, Obj> => !!obj[key];

  export type PartialBy<
    Obj extends Any,
    K extends Key.OfUnion<Obj> | (string & {}),
  > = Omit<Obj, K> & Partial<Pick.FromUnion<Obj, K>>;
  export type PartialExcept<
    Obj extends Any,
    K extends Key.OfUnion<Obj> | (string & {}),
  > = Pick.FromUnion<Obj, K> & Partial<Omit<Obj, K>>;

  export type StrictRequired<T> = {
    [P in keyof T]-?: Exclude<T[P], undefined>;
  };

  export type RequiredBy<
    Obj extends Any,
    K extends Key.OfUnion<Obj> | (string & {}),
  > = Omit<Obj, K> & StrictRequired<Pick.FromUnion<Obj, K>>;
  export type RequiredExcept<
    Obj extends Any,
    K extends Key.OfUnion<Obj> | (string & {}),
  > = Pick.FromUnion<Obj, K> & StrictRequired<Omit<Obj, K>>;

  /**
   * Facilitates conditional optional fields,
   * @example
   * <T>(
   *   ...,
   *   options: UObject.MapToOptional<
   *     { requiredIfTNotString: T extends string ? SomeType | undefined : SomeType, ... },
   *     undefined
   *   >
   * ) => ...
   */
  export type MapToOptional<T, Target> = {
    [K in keyof T as Extract<T[K], Target> extends never ? K : never]: T[K];
  } & {
    [K in keyof T as Extract<T[K], Target> extends never ? never : K]?: T[K];
  };

  export type DeepPartial<T> = {
    [P in keyof T]?: keyof T[P] extends never ? T[P] : DeepPartial<T[P]>;
  };
  export type DeepPartialBy<
    T,
    K extends string | number | symbol,
  > = T extends object
    ? T extends any[]
      ? DeepPartialBy<T[number], K>[]
      : {
          [P in keyof Omit<T, K>]: DeepPartialBy<T[P], K>;
        } & {
          [P in K & keyof T]?: T[P] extends object
            ? T[P] extends any[]
              ? T[P]
              : DeepPartialBy<T[P], K>
            : T[P];
        }
    : T;

  export type RequiredKeys<T extends Any> = {
    [K in keyof T]-?: {} extends Pick<T, K> ? never : K;
  }[keyof T];

  export type FromEntryUnion<T extends readonly [key: Key, value?: any]> = {
    [Key in T[0]]: Extract<T, readonly [Key, any]>[1] extends never
      ? T[1]
      : Extract<T, readonly [Key, any]>[1];
  };

  export type ExpandUnion<T extends Any> = T extends any
    ? Value<{
        [Key in keyof T]: UTuple.FromUnion<T[Key]> extends infer UnionTuple
          ? Value<{
              [I in Exclude<keyof UnionTuple, keyof []>]: Override<
                T,
                UType.Narrow<{ [_ in Key]: UnionTuple[I] }, Partial<T>>
              >;
            }>
          : never;
      }>
    : never;

  export type Path<T extends Any, Prefix extends Key[] = []> =
    // TODO: Improve true type performance, use flexible type until then
    any extends any
      ? UObject.Key[]
      : UType.Default<
          Value<{
            [Key in keyof T]: T[Key] extends Any
              ? T[Key] extends T
                ? UObject.Key[]
                : [...Prefix, Key] | Path<T[Key], [...Prefix, Key]>
              : [...Prefix, Key];
          }>,
          Key[]
        >;
  export type Override<T extends Any, Overrides> = Omit<T, keyof Overrides> &
    Overrides;

  export const from = {
    keys<const Key extends UObject.Key, T>(keys: readonly Key[], value: T) {
      return Object.fromEntries(keys.map((key) => [key, value])) as Record<
        Key,
        T
      >;
    },
  };

  export const is = (maybeObj: any): maybeObj is Any =>
    typeof maybeObj === "object" && maybeObj !== null;

  export const entries = <Obj extends Any>(obj: Obj) =>
    Object.entries(obj) as Entry.FromNative<Obj>[];

  // Use if `in` keyword doesn't narrow type properly
  export function hasKey<Obj extends Any, Key extends UObject.Key.OfUnion<Obj>>(
    obj: Obj,
    key: Key,
  ): obj is Obj & { [_ in Key]: any };
  export function hasKey<Obj extends Any, Key extends UObject.Key>(
    obj: Obj,
    key: Key,
  ): key is Key & UObject.Key.OfUnion<Obj>;
  export function hasKey(obj: Any, key: Key) {
    return key in obj;
  }

  export type Select<T, R = any> =
    | ((obj: T) => R)
    | (UType.IsAny<T> extends true
        ? UObject.Key
        : T extends Any
          ? Key.FilterByEntry<T, [UObject.Key, R]>
          : never);
  export declare namespace Select {
    // Using infer with select doesn't work, use function variant from type to
    // resolve these
    type Subject<S extends Select<any>> = S extends UFunction.Any
      ? Parameters<S>[0]
      : never;

    type Result<T, S extends Select<any>> = S extends UFunction.Any
      ? ReturnType<S>
      : T extends Any
        ? S extends Key.OfUnion<T>
          ? Value.OfUnion<T, S>
          : never
        : never;
  }
  export function createSelector<S extends Select<any>>(
    select: S,
  ): <Obj extends Select.Subject<S>>(obj: Obj) => Select.Result<Obj, S> {
    if (typeof select !== "function") {
      const key = select;
      // @ts-expect-error Ignore generic constraint
      select = (obj) => obj[key];
    }

    return select as any;
  }

  export function transform<
    Obj extends UObject.Any,
    Result extends readonly [UObject.Key, any],
  >(
    obj: Obj,
    transform: (
      entry: Entry.FromNative<Obj>,
    ) => Result | false | null | undefined,
  ) {
    // TODO: Benchmark against building object with loop
    return Object.fromEntries(
      Object.entries<Value<Obj>>(obj).flatMap((entry) => {
        const res = transform(entry as any);
        return res ? [res] : [];
      }) as any,
    ) as UObject.FromEntryUnion<Result>;
  }
  transform.deep = <
    Obj extends Any,
    Result extends readonly [UObject.Key, any],
  >(
    obj: Obj,
    transform: (
      entry: Entry.FromNative<Obj>,
      next: () => any,
      obj: Obj,
    ) => Result | false | null | undefined,
  ) =>
    (function next(obj: any): any {
      if (!obj || typeof obj !== "object") return obj;
      if (Array.isArray(obj)) return obj.map(next);
      return UObject.transform(obj, ([key, value]) =>
        transform(
          [key, value] as Entry.FromNative<Obj>,
          () => next(value),
          obj,
        ),
      );
    })(obj);

  export async function transformAsync<
    Obj extends UObject.Any,
    Result extends readonly [UObject.Key, any],
  >(
    obj: Obj,
    transform: (
      entry: Entry.FromNative<Obj>,
    ) => UPromise.Awaitable<Result | false | null | undefined>,
  ) {
    return Object.fromEntries(
      (
        await Promise.all(
          Object.entries<Value<Obj>>(obj).map(async (entry) => {
            const res = await transform(entry as any);
            return res ? [res] : [];
          }) as any,
        )
      ).flat(),
    ) as Promise<UObject.FromEntryUnion<Result>>;
  }

  export type TrimKeys<
    Obj extends Record<`${Prefix}${string}${Suffix}`, any>,
    Prefix extends string,
    Suffix extends string = "",
  > = {
    [Key in keyof Obj as Key extends `${Prefix}${infer T}${Suffix}`
      ? T
      : never]: Obj[Key];
  };
  export const trimKeys = <
    Obj extends Record<`${Prefix}${string}${Suffix}`, any>,
    Prefix extends string,
    Suffix extends string = "",
  >(
    obj: Obj,
    prefix: Prefix,
    suffix = "" as Suffix,
  ): TrimKeys<Obj, Prefix, Suffix> =>
    Object.fromEntries(
      Object.entries(obj).map(([k, v]) => {
        if (!k.startsWith(prefix))
          throw new Error(
            `Found key "${k}" that does not start with prefix "${prefix}"`,
          );
        if (!k.endsWith(suffix))
          throw new Error(
            `Found key "${k}" that does not start with suffix "${suffix}"`,
          );

        return [k.slice(prefix.length).slice(0, -suffix.length || Infinity), v];
      }),
    ) as any;

  export const inverse = <const Obj extends Record<Key, Key>>(obj: Obj) =>
    transform(obj, ([key, value]: any) => [value, key]) as {
      [Key in keyof Obj as Obj[Key]]: Key;
    };

  export const inverseMap = <const Obj extends Record<Key, any>>(
    obj: Obj,
  ): Map<Value<Obj>, keyof Obj> =>
    new Map(Object.entries(obj).map(([key, value]) => [value, key]));

  export const omit = <Obj extends UObject.Any, Props extends (keyof Obj)[]>(
    obj: Obj,
    props: Props,
  ): Omit<Obj, Props[number]> =>
    transform(
      obj,
      (
        // TODO: Fix transform type
        [key, value]: any,
      ) => !props.includes(key) && [key, value],
    ) as any;

  export const isPartialOf = <
    Obj extends UObject.Any,
    Partial extends UObject.Any,
  >(
    obj: Obj,
    extended: Partial,
  ): obj is Extract<Obj, Partial> =>
    Object.entries(obj).every(
      ([key, value]) => value === (extended as any)[key],
    );

  export const getInstanceOf = <
    Constructor extends new (...args: any[]) => any,
  >(
    maybeInstance: unknown,
    constructor: Constructor,
  ): InstanceType<Constructor> | undefined =>
    maybeInstance instanceof constructor ? maybeInstance : undefined;

  export const merge = UProxy.merge;

  export const equal = (() => {
    const date = Symbol("Date");

    const normalize = (obj: any) =>
      UObject.transform(obj, ([k, v]) => [
        k,
        v instanceof Date ? [date, v.toISOString()] : v,
      ]);

    return (a: any, b: any) => {
      if (a === b) return true;
      if (!a || !b) return false;
      if (typeof a !== "object" || typeof b !== "object") return false;

      return RecordTuple.deep(normalize(a)) === RecordTuple.deep(normalize(b));
    };
  })();

  export const isEmpty = (obj: Any) => Object.keys(obj).length === 0;

  export function groupByEntry<T, K extends Key, V>(
    iterable: Iterable<T>,
    fn: (item: T) => [K, V] | UBoolean.Falsy,
  ) {
    const res = {} as Record<K, V[]>;
    for (const item of iterable) {
      const maybeEntry = fn(item);
      if (!maybeEntry) continue;
      const [key, value] = maybeEntry;
      (res[key] ??= []).push(value);
    }
    return res;
  }

  export const groupByMultiple = <T, Key extends UObject.Key>(
    iterable: Iterable<T>,
    keySelector: (item: T, index: number) => readonly Key[],
  ) => {
    const groups: Partial<Record<Key, T[]>> = {};
    let i = 0;
    for (const item of iterable) {
      for (const key of keySelector(item, i)) {
        if (groups[key]?.includes(item)) continue;
        (groups[key] ??= []).push(item);
      }
      i++;
    }
    return groups;
  };

  export const deepKey = (() => {
    const deepKey = (keyTransform: (key: string) => Key) => {
      const walk = (v: unknown) =>
        v && typeof v === "object" ? deepKey(keyTransform)(v) : v;

      return (obj: UObject.Any): UObject.Any =>
        obj &&
        ((Array.isArray(obj)
          ? obj.map(walk)
          : transform(obj, ([k, v]) => [
              keyTransform(k as string),
              walk(v),
            ])) as UObject.Any);
    };

    return Object.assign(deepKey, {
      toCamel: deepKey((k) => k.replace(/_[a-z]/g, (s) => s[1]!.toUpperCase())),
      toSnake: deepKey((k) =>
        k.replace(/[A-Z]/g, (s) => `_${s.toLowerCase()}`),
      ),
    });
  })();

  export function entriesWithSymbol(obj: UObject.Any) {
    const allKeys = [...Object.keys(obj), ...Object.getOwnPropertySymbols(obj)];
    return allKeys.map((key) => [key, obj[key as keyof UObject.Any]]);
  }

  export function deepClone<T extends any>(obj: T): T {
    if (typeof obj !== "object" || obj === null) return obj;
    if (Array.isArray(obj)) return obj.map(deepClone) as T;
    if (obj instanceof Date) return new Date(obj) as T;
    return Object.fromEntries(
      entriesWithSymbol(obj).map(([key, value]) => [key, deepClone(value)]),
    ) as T;
  }

  export namespace CanonicalString {
    declare const shape: unique symbol;

    export type WithShape<T> = string & { [shape]: T };

    export const from = <T extends UObject.Any>(obj: T) => {
      const sortObject = (obj: UObject.Any): UObject.Any => {
        if (!UObject.is(obj) || obj instanceof Date) return obj;

        if (Array.isArray(obj)) return obj.map(sortObject);

        return Object.fromEntries(
          Object.keys(obj)
            .sort()
            .map((key) => [key, sortObject(obj[key as keyof typeof obj])]),
        );
      };
      return JSON.stringify(sortObject(obj)) as WithShape<T>;
    };
  }

  export type GetByPath<
    Obj extends UObject.Any,
    Path extends UObject.Path<Obj>,
  > = Path extends [
    infer NextKey extends Key,
    ...infer Rest extends UObject.Key[],
  ]
    ? Obj extends Record<NextKey, infer T>
      ? Rest extends []
        ? T
        : T extends UObject.Any
          ? GetByPath<T, Rest>
          : never
      : never
    : never;

  export const getByPath = Object.assign(
    <Obj extends UObject.Any, Path extends UObject.Path<Obj>>(
      obj: Obj,
      path: Path,
    ) =>
      (function next(current: any, i = 0): any {
        return i >= path.length
          ? current
          : next(current[(path as any)[i]], i + 1);
      })(obj),
    {
      safe<Obj extends UObject.Any, Path extends UObject.Path<Obj>>(
        obj: Obj,
        path: Path,
      ) {
        try {
          return getByPath(obj, path);
        } catch (error) {
          return;
        }
      },
    },
  );
  export const mut = {
    setByPath: Chainable.create(
      Chainable.wrapFactory(
        ({ createParents = false }) =>
          <Obj extends UObject.Any>(
            obj: Obj,
            path: UObject.Path<Obj>,
            value: any,
          ) =>
            (function next(current: any, i = 0) {
              if (!current)
                throw new Error(
                  "Field in path is undefined, if you need to create parents as needed, use setByPath.createParents.",
                );
              const property = (path as any)[i] as any;
              if (i === path.length - 1) {
                current[property] = value;
              } else {
                if (createParents) current[property] ??= {};
                next(current[property], i + 1);
              }
            })(obj),
      ),
      { createParents: { createParents: true } },
    ),
  };
}

export default UObject;
