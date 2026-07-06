import type Class from "../../src/model/Class.js";

/** The babel transform's emitted association target —
 * `() => import("./Book.js").then((m) => m.default)`, a thunk resolving to
 * the class — typed as the class it stands in for, which is what authored
 * code passes and the types see. This is the ONLY deferred target form the
 * runtime accepts; thunks are never hand-written. */
export const codeSplit = <T extends Class>(target: T): T =>
  (() => Promise.resolve(target)) as unknown as T;
