import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

// The one rule the Effect-first rework requires (eslint-plugin.md): every
// terminal and `Orm.transaction(fn)` is a lazy `Orm.EffectPromise`, so a
// dropped one runs nothing. `checkThenables` is what makes the stock rule
// see thenables that are not Promises.
export default defineConfig(
  {
    ignores: [
      "dist/**",
      "docs/**",
      ".superpowers/**",
      // the vendored playground library, outside the compile surface
      "src/utils/**",
      // agent configuration, not ORM code
      ".claude/**",
      ".codex/**",
      ".agents/**",
    ],
  },
  {
    files: ["**/*.ts", "**/*.mts"],
    extends: [tseslint.configs.base],
    languageOptions: {
      parserOptions: {
        // the build config sits outside every tsconfig program
        projectService: { allowDefaultProject: ["tsdown.config.ts"] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": ["error", { checkThenables: true }],
    },
  },
);
