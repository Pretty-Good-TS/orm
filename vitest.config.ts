import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    typecheck: {
      enabled: true,
      include: ["tests/types/**/*.test-d.ts"],
      tsconfig: "./tsconfig.json",
      // The forked compiler (traits.md "Compiler constraint"); addressed by
      // path because both it and `typescript` publish a `tsc` bin.
      checker: "node_modules/@pretty-good/typescript/bin/tsc",
    },
    testTimeout: 30000,
  },
});
