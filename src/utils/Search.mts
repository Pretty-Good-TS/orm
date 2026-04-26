import Fuse from "fuse.js";

import UBoolean from "./UBoolean.mts";
import UFunction from "./UFunction.mts";
import UObject from "./UObject.mts";
import UString from "./UString.mts";

namespace Search {
  export type By<T> = Record<
    string,
    UObject.Select<T, string | UBoolean.Falsy>
  >;
  export type Options<T> = {
    all?: boolean;
    limit?: number;
    by?: By<T>;
  };

  export type Result<
    T,
    By extends Search.By<T> = {
      value: (obj: T) => string;
    },
  > = {
    target: T;
    by: {
      [K in keyof By]: {
        value: UObject.Select.Result<T, By[K]>;
        highlight<R>(mapSegment: (match: string) => R): (string | R)[] & {
          or<T>(other: T): (string | R)[] | T;
        };
      };
    };
  };
  export namespace Result {
    export const createMatchless = <T, By extends Search.By<T>>(
      target: T,
      by: By,
    ): Result<T, By> => ({
      target,
      // @ts-expect-error
      by: UObject.transform(by, ([key, selector]) => {
        const value = UObject.createSelector(selector)(target as any);
        return [
          key,
          {
            value,
            highlight: () =>
              Object.assign([value], {
                or: (other: any) => (value ? [value] : other),
              }),
          },
        ];
      }),
    });
  }

  export type Index<T, By extends Search.By<T>> = {
    query(query: string): Result<T, By>[];
    collection: T[];
  };

  export function index<
    T extends string,
    By extends Search.By<T> = {
      value: (obj: T) => string;
    },
  >(
    collection: T[],
    options?: UObject.Override<
      Options<T>,
      {
        by?: By;
      }
    >,
  ): Index<T, By>;
  export function index<T, By extends Search.By<T>>(
    collection: T[],
    options: UObject.Override<
      Options<T>,
      {
        by: By;
      }
    >,
  ): Index<T, By>;
  export function index(
    collection: any[],
    options?: Options<any>,
  ): Index<any, Record<string, UObject.Select<any, string>>> {
    const {
      all,
      limit = Infinity,
      by = { value: UFunction.identity } as never,
    } = options || {};

    const keys = Object.keys(by);
    const selectors = Object.values(by).map((selector) =>
      UObject.createSelector(selector),
    );
    const fuse = new Fuse(
      // Fuse will ignore keys if collection is array of strings, wrap items in
      // object to prevent this. Collection can be list of ids which resolve to
      // objects in getFn.
      collection.map((item) => ({ wrap: item })),
      {
        keys: selectors.map((selector, i) => ({
          name: `${i}`,
          getFn: (target) => selector(target.wrap) || "",
        })),
        includeMatches: true,
        findAllMatches: true,
        threshold: 0.4,
      },
    );

    return {
      query(query) {
        const res = fuse.search(query, limit ? { limit } : undefined);

        if (query.length === 0)
          return all
            ? collection
                .slice(0, limit)
                .map((target) => Result.createMatchless(target, by))
            : [];

        return res.map((result) => {
          const res = Result.createMatchless(result.item.wrap, by);

          Object.assign(
            res.by,
            Object.fromEntries(
              result.matches!.map((result) => [
                keys[
                  // @ts-expect-error
                  result.key
                ],
                {
                  value: result.value,
                  highlight: (mapSegment: (match: string) => any) => {
                    const res = UString.splitAt(
                      result.value!,
                      result.indices
                        // Fuse gives inclusive index 🤷
                        .map(([start, end]) => [start, end + 1])
                        .flat(),
                    ).map((segment, i) =>
                      i % 2 ? mapSegment(segment) : segment,
                    );
                    return Object.assign(res, { or: () => res });
                  },
                },
              ]),
            ),
          );

          return res;
        });
      },
      get collection() {
        return collection;
      },
      set collection(value) {
        fuse.setCollection(value.map((item) => ({ wrap: item })));
        collection = value;
      },
    };
  }
}

export default Search;
