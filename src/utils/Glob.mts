import globrex from "globrex";

import UFunction from "./UFunction.mts";

namespace Glob {
  export const toRegex = UFunction.memo(
    (glob: string) => globrex(glob, { globstar: true }).regex as RegExp
  );

  export const testPath = (glob: string, path: string) =>
    toRegex(glob).test(path);
}

export default Glob;
