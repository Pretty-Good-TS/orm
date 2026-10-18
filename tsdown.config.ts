import { defineConfig } from "tsdown";

// One entry point per subpath export: core (isomorphic, no Node-only
// imports), the kysely adapter (server), the babel code-splitting transform
// (build-time), and the plugins, each mounted only by adapters that need it
// (lower-uncorrelated-subqueries: inline IN subqueries; lower-projection:
// column projection; lower-scalar-aggregates: the scalar decorrelation
// cure; forward-scopes / lower-scopes: the two edges of by-name scope
// travel; flatten-scopes: the pre-grouping normalization;
// lower-composite-comparisons: the row-value comparison or-tree;
// lower-includes: the batched include plan). Separate entries
// keep kysely out of frontend bundles entirely — and each plugin out of
// every bundle that doesn't mount it.
export default defineConfig({
  entry: [
    "./src/index.ts",
    "./src/adapters/kysely.ts",
    "./src/babel.ts",
    "./src/plugins/lower-uncorrelated-subqueries.ts",
    "./src/plugins/lower-projection.ts",
    "./src/plugins/lower-scalar-aggregates.ts",
    "./src/plugins/flatten-scopes.ts",
    "./src/plugins/forward-scopes.ts",
    "./src/plugins/lower-scopes.ts",
    "./src/plugins/translate-driver-dates.ts",
    "./src/plugins/lower-composite-comparisons.ts",
    "./src/plugins/lower-includes.ts",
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
