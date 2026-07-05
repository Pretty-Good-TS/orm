---
name: monorepo-structure
description: Layout of the pnpm/Turbo monorepo — apps vs packages, workspace dependencies, the pnpm catalog, where new code goes. Use when adding a new app/package, picking a dependency version, or wiring workspace imports.
---

# Monorepo structure

## Top-level layout

```
js-monorepo/
├── apps/                # Deployable apps (Solid Start, Capacitor, web extensions, Node scripts)
├── packages/            # Reusable libraries — workspace deps prefixed @repo/* or @rock-solid/* or @app-modules/*
├── scripts/             # Deno scripts (dev orchestration, setup)
├── bin/                 # Setup binaries
├── docs/                # Migration notes
├── patches/             # pnpm patch files
├── pnpm-workspace.yaml  # Workspace + catalog config
├── turbo.json           # Task graph + caching
├── process-compose.yaml # Local dev orchestration (with Caddy reverse proxy)
└── flake.nix            # Nix dev shell (node, deno, pnpm, caddy, ...)
```

## Apps

Each entry in `apps/` is its own deployable. Most are Solid Start (e.g. `apps/interviews`); `apps/internal-webext` is a WXT web extension; `apps/generators` is a Deno watcher that drives `.gen.ts` files.

Don't add cross-app utilities to `apps/<something>/`. If two apps need it, extract a `packages/` lib.

## Packages

`packages/` holds three families of workspace libraries, distinguished by npm scope:

| Scope            | Examples                                     | Role                                                                                         |
| ---------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `@repo/*`        | `utils`, `ui`, `signals`, `protobuf`, `rest` | Shared libraries consumed by apps & each other                                               |
| `@rock-solid/*`  | `feature-store`, `undestructure`             | External-style Solid plugins authored here                                                   |
| `@app-modules/*` | `core`, `common`, `payment-methods`, ...     | Cross-app feature modules (analytics + overlays) plugged into an app via `AppModuleRegistry` |

Most packages are **source-only** — they have `"exports": { ".": "./src/index.ts", "./*": "./src/*.ts" }` and the consumer's bundler picks up the TypeScript directly. A few build ahead (`utils-babel` → Rollup CJS+ESM, `utils-build` → tsdown); only build when the package is consumed from a context that can't handle source TS (Node CLIs, Babel plugins, build tooling).

## Workspace dependencies

Reference workspace packages with `"workspace:^"` (or `"workspace:*"` for dev configs):

```json
"dependencies": {
  "@repo/ui": "workspace:^",
  "@repo/typescript-config": "workspace:*"
}
```

Import them with their published name, not relative paths:

```ts
import UArray from "@repo/utils/UArray"; // single-module subpath import
import Button from "@repo/ui/buttons/Button"; // package + subpath
```

`@repo/utils` exports every module under `./src/*.ts` via the `"./*"` exports glob — import the specific module rather than a barrel index when possible (smaller graphs, clearer intent).

## The pnpm catalog

`pnpm-workspace.yaml` has a `catalog:` block that centralizes versions of cross-cutting deps (Solid, TypeScript, Vite, Vitest, Zod, etc.). Reference them as `"catalog:"`:

```json
"dependencies": {
  "solid-js": "catalog:",
  "zod": "catalog:"
}
```

When adding or bumping a dep that more than one package uses, **put it in the catalog first**, then reference it. Don't pin different versions in different packages — the lockfile will diverge.

`overrides:` in the same file forces a version across the whole tree (used for Babel, Solid patches, TypeScript). Don't add an override unless a transitive needs forcing — the catalog handles direct deps.

`patchedDependencies:` lists pnpm patches stored in `patches/`. Apply via `pnpm patch <pkg>` then commit the diff.

## TypeScript paths

Apps usually expose:

- `~/*` → `./src/*` (local source)
- `~shared/*` → `./src-shared/*` (shared between client and server entry points)

Workspace packages stay under their npm names — no `~` alias inside `packages/`.

## Turbo

`turbo.json` defines four cached tasks (`build`, `lint`, `test`, `typecheck`) and two non-cached (`dev`, `test:watch`). The `^` prefix means "after dependencies' same task" — `"build": { "dependsOn": ["^build"] }` runs each package's build only once its workspace deps have built.

Use the root scripts to run anything at scale:

```bash
pnpm typecheck     # all packages, parallel
pnpm lint          # all packages, parallel
pnpm test          # all packages, parallel
pnpm autofix       # lint:fix + stylelint:fix + format
```

For a single package, `pnpm <package-shortcut> <script>` (e.g. `pnpm main dev`, `pnpm ui typecheck`) — shortcuts are defined at the top of root `package.json`.

**Prefer the generator — `pnpm generate package <name>` (see `run-template-generator`).** Hand-scaffolding is error-prone because the generator wires up several registrations that are individually easy to forget:

- the root `package.json` alias (`pnpm <name>` → `pnpm --filter @repo/<name>`), via `TemplateGenerator.RootAlias.register`;
- for a Deno package, **root `deno.jsonc` workspace membership** and its **`.vscode/settings.json` `deno.enablePaths`** entry, via `Workspace.Deno.register` / `registerInEditor`. Miss the `deno.enablePaths` entry and the editor type-checks the package with tsserver instead of the Deno LSP — deno-only imports (e.g. the `@deno-types` babel barrels, whose callable CJS default only Deno resolves) then mis-resolve in the editor **even though `deno check` passes**.

If you must scaffold by hand:

1. Copy `packages/template/` (excluded from the workspace) as your starting point.
2. Set `"name"` to `@repo/<name>` or `@app-modules/<name>` based on the family.
3. Extend the right tsconfig from `@repo/typescript-config` (see `typescript-conventions` skill).
4. Extend the right eslint config from `@repo/eslint-config`.
5. Add a `dev` script if it should run during `pnpm dev` (the dev orchestrator picks it up from Turbo).
6. Add the root `package.json` alias (`TemplateGenerator.RootAlias.register` — see `build-and-tooling`).
7. **For a Deno package** (one whose `typecheck` is `deno check`): add a `deno.gen.ts` (see `build-and-tooling`), add it to the root `deno.jsonc` workspace list, **and** add `./packages/<name>` to `deno.enablePaths` in `.vscode/settings.json` — or the editor silently falls back to tsserver for it.

## Adding a new app

Use `apps/template-solid-start/` as the template. Configure `app.config.mts` with `UViteConfig.base(...)` from `@repo/utils-build` so the app picks up the shared Vite plugins (Sentry, env loading, etc.).
