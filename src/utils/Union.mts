declare namespace Union {
  type Common<T> = { [K in keyof T]: T[K] };

  type ToIntersection<T> = (T extends any ? (x: T) => void : never) extends (
    x: infer R,
  ) => void
    ? R
    : never;
}

export default Union;
