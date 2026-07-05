import { defineConfig } from "tsdown";

// Three entry points, three subpath exports: core (isomorphic, no Node-only
// imports), the kysely adapter (server), and the babel code-splitting
// transform (build-time). Separate entries keep kysely out of frontend
// bundles entirely.
export default defineConfig({
  entry: ["./src/index.ts", "./src/adapters/kysely.ts", "./src/babel.ts"],
  format: ["esm"],
  dts: true,
  outDir: "dist",
  inlineOnly: false,
});
