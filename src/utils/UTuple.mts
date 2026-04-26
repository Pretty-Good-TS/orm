import Union from "./Union.mts";
import UType from "./UType.mts";

namespace UTuple {
  type BuildPowersOf2LengthArrays<
    N extends number,
    R extends never[][],
  > = R[0][N] extends never
    ? R
    : BuildPowersOf2LengthArrays<N, [[...R[0], ...R[0]], ...R]>;

  type ConcatLargestUntilDone<
    N extends number,
    R extends never[][],
    B extends never[],
  > = B["length"] extends N
    ? B
    : [...R[0], ...B][N] extends never
      ? ConcatLargestUntilDone<
          N,
          R extends [R[0], ...infer U]
            ? U extends never[][]
              ? U
              : never
            : never,
          B
        >
      : ConcatLargestUntilDone<
          N,
          R extends [R[0], ...infer U]
            ? U extends never[][]
              ? U
              : never
            : never,
          [...R[0], ...B]
        >;

  type Replace<R extends any[], T> = { [K in keyof R]: T };

  export type Of<T, N extends number> = number extends N
    ? T[]
    : {
        [K in N]: BuildPowersOf2LengthArrays<K, [[never]]> extends infer U
          ? U extends never[][]
            ? Replace<ConcatLargestUntilDone<K, U, []>, T>
            : never
          : never;
      }[N];

  type LastOf<T> =
    Union.ToIntersection<T extends any ? () => T : never> extends () => infer R
      ? R
      : never;

  type Push<T extends any[], V> = [...T, V];

  export type FromUnion<
    T,
    L = LastOf<T>,
    N = [T] extends [never] ? true : false,
  > = true extends N ? [] : Push<FromUnion<Exclude<T, L>>, L>;

  export type IntersectItems<T extends any[]> = T extends [
    infer First,
    ...infer Rest,
  ]
    ? First & IntersectItems<Rest>
    : T extends []
      ? {}
      : Union.ToIntersection<T[number]>;

  export type HasPositionalValues<T extends readonly any[]> =
    T[number][] extends T ? false : true;

  export type Required<T extends any[]> =
    HasPositionalValues<T> extends false
      ? NonNullable<T[number]>[]
      : T["length"] extends 0
        ? []
        : T extends [_?: infer First, ...infer Rest]
          ? [First, ...Required<Rest>]
          : never;

  export type Partial<T extends any[]> =
    HasPositionalValues<T> extends false
      ? (T[number] | undefined)[]
      : T["length"] extends 0
        ? []
        : T extends [_?: infer First, ...infer Rest]
          ? [First?, ...Partial<Rest>]
          : never;

  export type CutAt<T extends readonly any[], N extends number> =
    HasPositionalValues<T> extends false ? [T, T] : CutAtImpl<T, N>;

  export namespace CutAt {
    export type Strict<T extends readonly any[], N extends number> =
      HasPositionalValues<T> extends false
        ? [UTuple.Of<T[number], N>, T]
        : CutAtImpl<T, N>;
  }

  type CutAtImpl<
    T extends readonly any[],
    I extends number,
    Left extends any[] = [],
  > = UTuple.Required<Left>["length"] extends I
    ? [Left, T]
    : T extends []
      ? [Left, []]
      : T extends readonly [infer First, ...infer Rest]
        ? CutAtImpl<Rest, I, [...Left, First]>
        : T extends readonly [_?: infer First, ...infer Rest]
          ? CutAtImpl<Rest, I, [...Left, First?]>
          : never;

  export type Join<T extends readonly string[], Separator extends string> =
    HasPositionalValues<T> extends false
      ? string
      : T extends readonly [
            infer First extends string,
            ...infer Rest extends string[],
          ]
        ? `${First}${Rest extends readonly [string, ...string[]]
            ? `${Separator}${Join<Rest, Separator>}`
            : ""}`
        : "";
}

export default UTuple;
