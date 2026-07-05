---
name: app-modules
description: How cross-app feature modules are composed via @app-modules/* — AppModuleRegistry, AppModule.Config, where to put shared overlays and analytics. Use when adding/wiring a feature that spans multiple apps.
---

# App modules

`@app-modules/*` packages are how features that span multiple Solid apps are packaged. Each module exports:

- An **analytics events schema** (StructuredEvents).
- An **overlay map** (lazy-loaded overlay components keyed by route-like paths).
- Optionally: state features (built on `@rock-solid/feature-store`), overlays, components, errors, utils.

Apps compose modules via `AppModuleRegistry`.

## The contract

```ts
// packages/app-modules/core/src/index.ts
import { OverlayComponent } from "solid-overlays";

import { StructuredEvents } from "@repo/utils/Analytics";
import UProxy from "@repo/utils/UProxy";
import UTuple from "@repo/utils/UTuple";

namespace AppModule {
  export type Config = {
    readonly analyticsEvents: StructuredEvents.Schema;
    readonly overlayMap: Record<
      string,
      () => Promise<{ default: OverlayComponent }>
    >;
  };

  export const merge = <T extends AppModule.Config[]>(...configs: T) =>
    configs
      .slice(1)
      .reduce(
        (acc, config) => UProxy.merge(acc, config),
        configs[0]!
      ) as UTuple.IntersectItems<T>;
}

export default AppModule;
```

Each module exports a config that `satisfies AppModule.Config`:

```ts
// packages/app-modules/payment-methods/src/config.ts
import type AppModule from "@app-modules/core";

import events from "./analytics/events";
import { overlayMap } from "./overlays";

export default {
  analyticsEvents: events,
  overlayMap,
} satisfies AppModule.Config;
```

## Composing in an app

Apps centralize their module registry in `src/app-modules.ts`:

```ts
// apps/<app>/src/app-modules.ts
import commonConfig from "@app-modules/common/config";
import { AppModuleRegistry } from "@app-modules/core";
import paymentMethodsConfig from "@app-modules/payment-methods/config";
import rentReportingConfig from "@app-modules/rent-reporting/config";

export default AppModuleRegistry.collect(
  commonConfig,
  paymentMethodsConfig,
  rentReportingConfig
);
```

`AppModuleRegistry.collect(...)` merges all configs into one. The merged registry exposes:

- `.analyticsEvents` — combined typed event schema.
- `.overlayMap` — combined overlay path → loader map.
- `.analyticsEventsWith(extra)` / `.overlayMapWith(...extras)` — for app-specific extensions on top.
- `.with(...moreConfigs)` — to add more modules.

The app then plugs this into its overlay router and analytics emitter at the root.

## Folder layout inside an `@app-modules/<name>` package

Match the existing modules (`payment-methods/`, `common/`, etc.):

```
src/
├── config.ts           # the satisfies AppModule.Config export
├── analytics/
│   └── events.ts       # StructuredEvents.Schema
├── models/             # domain models the module owns (see Models below)
├── overlays/
│   ├── index.ts        # overlayMap
│   └── <Overlay>.tsx
├── components/         # optional
├── state/              # optional, feature-store features
├── utils/              # optional
└── errors.ts           # optional, named error subclasses
```

Keep the public surface small — export only `config` as the default for the module, plus any types/components apps need to import directly.

## Models

A module owns its domain models under `src/models/`, exposed via the `@app-modules/<name>/models/*` subpath — add `"./models/*": "./src/models/*.ts"` to `exports` and the matching `tsconfig` `paths` entry (the template wires both and ships an empty `src/models/`). Models are the module's normalized domain types (typically wrapping backend payloads) plus their `normalize`/format helpers; import them within the module as `@app-modules/<name>/models/<Model>`.

There's no shared models package — each module owns the models for its domain. A model needed by more than one module belongs in `@app-modules/common/models/*`.

## Adding a new module

Prefer the generator — `pnpm generate app-module <name>` (the `@app-modules/template`) scaffolds the package, prompts for which apps to register it in (wiring `apps/<app>/src/app-modules.ts` + the workspace dep), and **auto-adds the root `package.json` alias**. If you scaffold by hand instead:

1. Copy an existing simple module (`@app-modules/rent-reporting` is small and good as a template).
2. Set its `package.json` `"name"` to `@app-modules/<name>`, `"exports"` to `{ ".": "./src/index.ts", "./*": "./src/*.ts" }`.
3. Add `@app-modules/core` as a dependency.
4. Wire it into each app that consumes it via `apps/<app>/src/app-modules.ts`.
5. Add the root alias `"app-modules/<name>": "pnpm --filter @app-modules/<name>"` (the generator does this for you via `TemplateGenerator.RootAlias.register` — see `build-and-tooling`).

## When NOT to use app-modules

- If a feature lives in one app only — keep it under `apps/<app>/src/...`.
- If a piece of logic is purely a runtime utility with no overlays / analytics / state — put it in `@repo/utils` (or the right utils package).
- If it's UI primitives reused across apps — `@repo/ui`.

App-modules are for **feature surfaces**: a coherent bundle of analytics + overlays + state that an app opts into wholesale.

## Don't

- Don't add app-specific code (single-app-only flows) inside an `@app-modules/*` package — modules must work in any app that registers them.
- Don't import an `@app-modules/*` package from another `@app-modules/*` package, unless it's `@app-modules/core`. Cross-module coupling defeats the point — extract shared code into a `@repo/*` package or `@app-modules/common`.
- Don't bypass the registry (e.g. directly importing an overlay path) when the registry exists — the registry is what gives type safety to the merged event/overlay surface.
