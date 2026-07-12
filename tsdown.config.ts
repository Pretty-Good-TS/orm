import { defineConfig } from "tsdown";

// One entry point per subpath export: core (isomorphic, no Node-only
// imports), the kysely adapter (server), the babel code-splitting transform
// (build-time), and the lowering plugins, each mounted only by adapters
// that need its client-side plan (lower-uncorrelated-subqueries: inline IN
// subqueries; lower-projection: column projection; lower-scalar-aggregates:
// the scalar decorrelation cure). Separate entries keep kysely out of
// frontend bundles entirely — and each plugin out of every bundle that
// doesn't mount it.
export default defineConfig({
  entry: [
    "./src/index.ts",
    "./src/adapters/kysely.ts",
    "./src/babel.ts",
    "./src/lower-uncorrelated-subqueries.ts",
    "./src/lower-projection.ts",
    "./src/lower-scalar-aggregates.ts",
  ],
  format: ["esm"],
  dts: true,
  outDir: "dist",
  inlineOnly: false,
  // TODO(dts plugin): Reflect's type-only utils/Case import makes the dts
  // bundler inline the utils type graph — including UString/UObject's
  // `declare global` blocks (String.split / Object.* overrides), which leak
  // into consumers' programs, plus ~27kB of unused declarations. Accepted
  // for now; strip `declare global` blocks (and tree-shake the dead utils
  // types) from emitted .d.mts here with a build plugin.
});
