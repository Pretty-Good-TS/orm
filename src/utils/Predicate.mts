namespace Predicate {
  export const guard = <T, R extends T>(
    value: T,
    predicate: (value: T) => value is R,
  ) => (predicate(value) ? value : undefined);
}

export default Predicate;
