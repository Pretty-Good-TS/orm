---
name: utilities-reference
description: Where to find reusable helpers — the U-prefix utility namespaces in @repo/utils, plus utils-client, utils-solid, utils-ts-api, utils-build, utils-babel. Use before writing a new helper, formatter, or codec.
---

# Utilities reference

Before writing a helper, check whether one already exists — most common operations are already covered by the namespace modules below. Each module is imported individually (deep import — no barrel needed):

```ts
import UArray from "@repo/utils/UArray";
import UDate from "@repo/utils/UDate";
import Money from "@repo/utils/Money";
```

## `@repo/utils` — runtime-agnostic helpers

In `packages/utils/src/`. Each file is a `namespace Foo { ... }` module exported as default.

`UObject` also augments the global `Object` constructor with precisely-typed `Object.groupBy`, `entries`, `fromEntries`, `keys`, `values`, and `assign`. Reach for `Object.groupBy(items, (x) => keyOf(x))` (paired with `Object.fromEntries` + array `toSorted`) instead of hand-rolling grouping/sorting with index bookkeeping — and drive group ordering from a declarative `as const` list, not magic rank numbers.

### `U*` — type/data manipulation

| Module                            | What it covers                                                                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UArray`                          | `ensure`, `dedupe`, `dedupeBy`, `partition`, `includesLiteral` (membership predicate that narrows), `sliceAfter`, `Map`/`Filter` types                                    |
| `UObject`                         | `merge`, `clone`, `partition` (split entries into `[matching, rest]` by a predicate), `groupByEntry`, `sortedKeys`, `pick`/`omit`, `Select`, `DeepPartial`, key utilities |
| `UString`                         | trim, case, template helpers                                                                                                                                              |
| `UNumber`                         | rounding, clamping, formatting bridges                                                                                                                                    |
| `UBoolean`                        | branching helpers                                                                                                                                                         |
| `UFunction`                       | `debounce`, `memo`, `noop`, `Any` type, deferral helpers                                                                                                                  |
| `UTuple`                          | `IntersectItems`, indexing, length-typed helpers                                                                                                                          |
| `UType`                           | type-level helpers (`Narrow`, `Default`, `UnionToIntersection`, `Nested`)                                                                                                 |
| `UDate` / `UTemporal`             | Date and Temporal (`temporal-polyfill`) helpers                                                                                                                           |
| `UPromise`                        | `Maybe<T>` (`T \| Promise<T>`), settle helpers                                                                                                                            |
| `UMap` / `UWeakMap` / `UIterable` | Collection helpers                                                                                                                                                        |
| `UNullable`                       | Narrow / map / chain over nullables                                                                                                                                       |
| `UCrypto`                         | Hash / random / encoding bridges                                                                                                                                          |
| `UPath`                           | Path-string manipulation                                                                                                                                                  |
| `UProxy`                          | Proxy-based merging (used by `AppModule.merge`)                                                                                                                           |
| `UError`                          | Error subclasses + serialization                                                                                                                                          |
| `URequest`                        | `Request`/`Response` helpers                                                                                                                                              |
| `UUri`                            | URL parsing                                                                                                                                                               |
| `UZod`                            | Zod schema extensions                                                                                                                                                     |
| `UChart`                          | Chart.js helpers                                                                                                                                                          |

### Domain primitives

| Module        | What it covers                                                                                                                                                                                                          |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Money`       | Money values (cents), arithmetic, formatting                                                                                                                                                                            |
| `PhoneNumber` | Phone parsing / formatting                                                                                                                                                                                              |
| `PostalCode`  | Zip / postal code validation                                                                                                                                                                                            |
| `Address`     | Structured address types + formatting                                                                                                                                                                                   |
| `FullName`    | Name parsing                                                                                                                                                                                                            |
| `Locale`      | Locale codes + helpers                                                                                                                                                                                                  |
| `Country`     | Country codes                                                                                                                                                                                                           |
| `Duration`    | Duration values + formatting                                                                                                                                                                                            |
| `DateRange`   | Date range types                                                                                                                                                                                                        |
| `Interval`    | Interval / range helpers                                                                                                                                                                                                |
| `Range`       | `Range(n)` → `[0, …, n-1]`, `Range(start, end)` → `[start, …, end-1]`. Use for counted loops: `for (const i of Range(n)) { … }`. Precise tuple types for small fixed `n`. See `typescript-conventions` "Counted loops". |
| `Compare`     | Sort comparators: `Compare.comparator(selector)` (or an array of selectors for multi-key) builds a `.sort()` comparator from a value-selector; `Compare.order.asc`/`.desc` for null ranking. Use instead of hand-writing `(a,b) => …` — see `code-style`. |
| `Payment`     | Payment-related types                                                                                                                                                                                                   |
| `Icon`        | Icon enum/registry helpers                                                                                                                                                                                              |
| `Md`          | Markdown parsing/serializing                                                                                                                                                                                            |
| `Json`        | JSON helpers with stable serialization                                                                                                                                                                                  |
| `Base64`      | Base64 encode/decode                                                                                                                                                                                                    |

### Cross-cutting infra

| Module         | What it covers                                                                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Codec`        | `type Codec<Decoded, Encoded> = { encode, decode }`                                                                                                                    |
| `Chainable`    | Builder/chain pattern — used to define fluent utilities with toggle and value modifiers. See `typescript-conventions` for when to reach for it vs an options argument. |
| `Channel`      | In-process pub/sub                                                                                                                                                     |
| `EventEmitter` | Typed event emitter                                                                                                                                                    |
| `Tagged`       | Branded / nominal types                                                                                                                                                |
| `Enum`         | Const-enum-shaped helpers                                                                                                                                              |
| `Predicate`    | Type-guard composition                                                                                                                                                 |
| `Analytics`    | `StructuredEvents.Schema` types and merging                                                                                                                            |
| `Log`          | Structured `console` wrapper (used by feature-store)                                                                                                                   |
| `PendingCache` | Async deduping cache                                                                                                                                                   |
| `SyncContext`  | Sync context propagation                                                                                                                                               |
| `Cleanup`      | Disposer pattern                                                                                                                                                       |
| `AsyncFn`      | `deferrable()`, function-as-async-resource                                                                                                                             |
| `Ease`         | Easing functions                                                                                                                                                       |
| `Search`       | Fuse.js search wrapper                                                                                                                                                 |
| `Glob`         | Path glob matching                                                                                                                                                     |
| `Table`        | 2D table helpers                                                                                                                                                       |
| `Symbols`      | Shared symbols                                                                                                                                                         |
| `AnyMap`       | Map with `any` key/value                                                                                                                                               |
| `Attachment`   | Attach-to-target helpers                                                                                                                                               |
| `Case`         | Type-level case conversion                                                                                                                                             |
| `Debug`        | Debug context                                                                                                                                                          |

## `@repo/utils-client` — browser-only

In `packages/utils-client/src/`. Use these only in code that runs in the browser.

| Module                                                                        | What it covers                                  |
| ----------------------------------------------------------------------------- | ----------------------------------------------- |
| `Platform`                                                                    | `isClient`, `isServer`, platform feature checks |
| `Css`                                                                         | `computedPxVariable.static(...)` etc.           |
| `Color`                                                                       | Color math                                      |
| `Storage`                                                                     | `localStorage` / `sessionStorage` wrappers      |
| `Animation`                                                                   | `requestAnimationFrame` helpers                 |
| `Env`                                                                         | Browser env detection                           |
| `Cleanup`                                                                     | Browser-specific disposers                      |
| `UEvent`, `UEventTarget`                                                      | Event helpers                                   |
| `UHTMLElement`, `UHTMLAnchorElement`, `UHTMLCollection`, `UHTMLScriptElement` | DOM helpers                                     |
| `UKeyboardEvent`, `UMouseEvent`                                               | Pointer/keyboard helpers                        |
| `Locale`                                                                      | Browser locale detection                        |

## `@repo/utils-solid` — Solid-aware helpers

In `packages/utils-solid/src/`. Components and reactive utilities; safe to import from `.tsx`.

| Module                | What it covers                                              |
| --------------------- | ----------------------------------------------------------- |
| `USolid`              | `useContext` with provider-required error, batching helpers |
| `UAccessor`           | Accessor adapters                                           |
| `UOwner`              | Owner / dispose helpers                                     |
| `StorePair`           | `[store, setStore]` pair type                               |
| `UContext`            | Context helpers                                             |
| `AppRouter`           | `@solidjs/router` wrappers                                  |
| `Debug`               | Reactive debug logger with context stack                    |
| `SolidAnalytics`      | Analytics context provider                                  |
| `createPropsProvider` | Typed prop-providing component factory                      |
| `PropsFor`            | Type helpers for component props                            |
| `USolidElement`       | Element/ref helpers                                         |
| `USolidStart`         | Solid Start specific helpers                                |

## `@repo/utils-ts-api`

TypeScript compiler API helpers — used by code-gen and template generators. Reach for these only if you're authoring tooling that walks TypeScript ASTs.

## `@repo/utils-build`

Vite config helpers. `UViteConfig.base({ envPaths, sentry, includeEnv, plugins })` is the entry point used by every app's `app.config.mts`. Add cross-app build behavior here rather than copying into each app.

## `@repo/utils-babel`

Babel AST helpers (`UBinding`, `UCallExpression`, `UFunctionLike`, `UImportDeclaration`, ...). Used by `@rock-solid/feature-store` and `@rock-solid/undestructure` plugins.

## `@repo/utils-capacitor`

Capacitor (mobile) plugin/runtime helpers. Only relevant to Capacitor-built apps.

## `@repo/utils-cli`

CLI scaffolding (uses Effect). Used by Deno scripts and template generators.

## Conventions when adding to these packages

- New helpers go in the right namespace module. Add a function to an existing `namespace` when it fits that namespace's concept; create a new module only when the helper introduces a distinct concept of its own.
- If you create a new module, follow the existing shape:
  ```ts
  namespace UFoo {
    export type X = ...;
    export const fn = ...;
  }
  export default UFoo;
  ```
- Add tests under `packages/<name>/src/_test_/` (vitest is configured at the package root).
- `@repo/utils` and `@repo/utils-client` are runtime-agnostic / browser respectively — don't import Solid into them. Solid-aware helpers live in `@repo/utils-solid`.

## Don't

- Don't add a one-off helper to an app's `src/utils/` if any other app could conceivably want it — start it in `@repo/utils` (or the relevant utils package) from day one.
- Don't import the package's barrel index (`@repo/utils`) when a single module will do — prefer `@repo/utils/UArray`. Bundlers tree-shake, but explicit imports are also easier to grep for.
- Don't duplicate built-ins. `UArray.dedupe` exists; reach for it before writing `[...new Set(...)]` again.
