import UFunction from "./UFunction.mts";

namespace AsyncFn {
  export const deferrable = <Args extends any[], R, Extensions = {}>(
    fn: (...args: Args) => Promise<(() => R) & Extensions>,
  ) =>
    Object.assign(
      (...args: Args) => fn(...args).then((resolve) => resolve()),
      {
        defer: (...args: Args) => fn(...args).then(UFunction.memo),
      },
      // Include properties attached to the original function
      fn,
    );
}

export default AsyncFn;
