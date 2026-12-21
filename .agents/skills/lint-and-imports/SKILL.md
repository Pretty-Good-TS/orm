---
name: lint-and-imports
description: ESLint rules and import-ordering convention used across the monorepo. Use when adding/reorganizing imports or hitting eslint warnings.
---

# Lint and imports

## Configs

`packages/eslint-config/base.js` is the universal foundation. Every package's `.eslintrc.js` extends one of the presets that build on it:

| Preset            | Notable additions                       |
| ----------------- | --------------------------------------- |
| `library`         | adds `dist/` to ignorePatterns          |
| `solid-library`   | inherits `library` (Solid packages)     |
| `solid-start`     | minimal extension for Solid Start apps  |
| `solid-app`       | minimal extension for Solid apps        |
| `capacitor-app`   | minimal extension for Capacitor builds  |
| `browser-library` | minimal extension for browser libraries |

Pick the preset that matches what you're writing.

## Universal rules (in base)

| Rule                               | Setting                                         |
| ---------------------------------- | ----------------------------------------------- |
| `unused-imports/no-unused-imports` | `error`                                         |
| `no-unused-vars`                   | `error`, `argsIgnorePattern: "^_"`              |
| `simple-import-sort/imports`       | `error` (groups below)                          |
| `no-undef`                         | off (covered by TypeScript)                     |
| `no-redeclare`                     | off (covered by TypeScript)                     |
| `no-dupe-class-members`            | off (TS method overloading)                     |
| `no-empty-pattern`                 | off                                             |
| Inherited                          | `eslint:recommended` + `prettier` compatibility |

Plugins: `only-warn` (turns errors into warnings — CI still fails on `--max-warnings 0`), `unused-imports`, `simple-import-sort`.

## Import group order

`simple-import-sort` is configured with the following groups, in order. Each group is sorted alphabetically; a blank line separates groups.

1. **Side-effect imports** — `import "core-js/stable/structured-clone";`
2. **Node.js builtins** — `import fs from "node:fs";`
3. **External packages** — `solid-js`, `@solidjs/*`, then everything else alphabetically (`@scope/pkg` after scoped roots).
4. **`@repo/*` packages.**
5. **`@app-modules/*` packages.**
6. **`~` path aliases** (app-local `~/*`, `~shared/*`).
7. **Parent imports** — `../foo`, then `..`.
8. **Sibling imports** — `./foo/bar`, then `./foo`, then `.`.
9. **Style imports** — `.scss`, `.css`.

Example:

```ts
import "core-js/stable/structured-clone";

import fs from "node:fs";

import { createSignal, Show } from "solid-js";
import { A } from "@solidjs/router";
import c from "class-c";
import { z } from "zod";

import UArray from "@repo/utils/UArray";
import Button from "@repo/ui/buttons/Button";

import paymentConfig from "@app-modules/payment-methods/config";

import { useUser } from "~/state/features/user";

import { computeFoo } from "../helpers";
import sibling from "./sibling";

import styles from "./Page.module.scss";
```

Run `pnpm lint:fix` to sort imports automatically.

## Unused vars / imports

- Imports that aren't referenced are removed by `unused-imports/no-unused-imports`. Don't suppress this; either use the import or delete it.
- Unused function args must start with `_` (`function foo(_unused, used) { ... }`).

## Don't

- Don't add `import type` — the repo doesn't use it (see `typescript-conventions`).
- Don't disable `simple-import-sort` for a "logical" grouping you prefer; the group order is a convention.
- Don't introduce relative imports across package boundaries inside a package (`../../other-pkg/src/...`). Import the workspace package by name.
- Don't add new ESLint rules ad-hoc in a single package — add them to the relevant preset in `@repo/eslint-config` so the rule applies everywhere.
- Don't bypass with `// eslint-disable-next-line` unless you have a specific reason; comment with the reason on the same line.
