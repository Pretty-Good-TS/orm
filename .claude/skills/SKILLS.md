# Skills index

Quick lookup for the right skill to load when starting work. Read `feature-recipes` first when starting any non-trivial implementation — it orchestrates the others.

These skills are the source of truth for this repo's conventions. They're committed and shared org-wide. When you learn a convention or preference that applies to anyone working here, add it to the relevant skill (see `skill-authoring`) — not to local per-user memory.

**Precedence when writing code:** follow the skill. Where the skills are silent, match the established convention of the surrounding module or package. But a pattern _existing_ in the codebase is not endorsement — the code is internally inconsistent and carries legacy the skills explicitly supersede (e.g. `interface Props`, missing input types). When surrounding code and a skill conflict, the skill wins; don't copy a neighbor just because it's there.

## By task

| Task                                                                                                  | Primary skill            | Also consult                                            |
| ----------------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------- |
| Adding a page / route                                                                                 | `routes-and-overlays`    | `analytics`, `localization`, `ui-primitives`            |
| Adding a multi-step flow / wizard                                                                     | `ordered-router`         | `routes-and-overlays`                                   |
| Adding a modal / sheet                                                                                | `routes-and-overlays`    | `forms` (if it's a form)                                |
| Adding a form                                                                                         | `forms`                  | `routes-and-overlays`, `localization`, `error-handling` |
| Adding state / data fetching                                                                          | `state-management`       | `api-and-data`, `analytics`, `error-handling`           |
| Calling a backend                                                                                     | `api-and-data`           | `state-management`, `error-handling`                    |
| Adding a tracked event                                                                                | `analytics`              | —                                                       |
| Adding a translated string                                                                            | `localization`           | —                                                       |
| Writing a Solid component                                                                             | `solid-components`       | `styling`, `utility-classes`, `ui-primitives`           |
| Picking a primitive / pre-built component                                                             | `ui-primitives`          | `solid-components`                                      |
| Rendering an icon                                                                                     | `icons`                  | `utility-classes`                                       |
| Applying class names inline                                                                           | `utility-classes`        | `styling`                                               |
| Authoring SCSS / module CSS                                                                           | `styling`                | `utility-classes`                                       |
| Handling errors                                                                                       | `error-handling`         | —                                                       |
| Sharing a feature across apps                                                                         | `app-modules`            | `state-management`, `analytics`                         |
| Writing a utility helper                                                                              | `utilities-reference`    | `typescript-conventions`                                |
| Writing tests                                                                                         | `testing`                | —                                                       |
| Reorganizing imports / lint warnings                                                                  | `lint-and-imports`       | —                                                       |
| New package / monorepo wiring                                                                         | `monorepo-structure`     | `build-and-tooling`                                     |
| Scaffolding a package/app (`pnpm generate`)                                                           | `run-template-generator` | `monorepo-structure`                                    |
| Build / dev tooling / `.gen.ts` watchers / changing a generated file                                  | `build-and-tooling`      | —                                                       |
| Designing a type / interface / function / module (modeling state, what to expose, whether to extract) | `design-principles`      | `typescript-conventions`                                |
| Code style — comments, immutability, iteration, callbacks                                             | `code-style`             | —                                                       |
| Type-system usage — types, generics, satisfies, Chainable                                             | `typescript-conventions` | `code-style`                                            |
| Don't know where to start                                                                             | `feature-recipes`        | —                                                       |
| Running a skill backtest                                                                              | `backtest`               | —                                                       |
| Writing / scoping / organizing a skill                                                                | `skill-authoring`        | —                                                       |

## By skill

- **`feature-recipes`** — End-to-end recipes (new page, new overlay, new state, new component, new utility). Start here for non-trivial work.
- **`monorepo-structure`** — apps vs packages, pnpm catalog, workspace deps, turbo.
- **`design-principles`** — Language-agnostic design: make invalid states unrepresentable, scope each abstraction to one responsibility, extract by concept (not to shorten).
- **`code-style`** — General JS/TS craft: comments, immutability (`const` / no-mutation), iteration (`for...of`, `Range`), reaching for named primitives over hand-rolled loops/`reduce`/rank-sorts, callback wrapping, arrow body style, async style.
- **`typescript-conventions`** — Type system: `type` vs `interface`, namespace+value fusion, `satisfies`, co-locating types, generics, casts, strict-null, `Chainable` utility design, `import` style, file extensions.
- **`solid-components`** — `D<Props>` undestructure, `declare namespace`, sub-components, `createPropsProvider`, `class-c` mode, control flow.
- **`state-management`** — Solid primitives, feature-store template (with `AsyncFn.deferrable`), `@repo/signals`, `@repo/utils-solid`.
- **`styling`** — SCSS modules, `class-c`, CSS variables, stylelint 8-pt grid.
- **`utility-classes`** — Global utility classes (`text:`, `color:`, `p-/m-`, `row`/`column`/`expand`, `icon:`, etc.).
- **`icons`** — `AppIcons` icon font, sizes, PUA-character escape sequences, the invisible-character gotcha.
- **`ui-primitives`** — Reference of `@repo/ui` components: buttons, inputs, containers, layout, info, animation, flow, navigation, overlays, errors.
- **`routes-and-overlays`** — Solid Start file-based routing, layouts/guards, solid-overlays system.
- **`ordered-router`** — `OrderedRouter` for multi-step flows: `Route`, `createRouterLocation`, `useOrderedRouter`, `PagesLayout`, page controllers.
- **`forms`** — `createForm` + zod + `<Form>` + `<Form.Submit>` complete template.
- **`api-and-data`** — `@repo/rest` calls, `@repo/api` origin config, `@app-modules/<name>/models`, telemetry.
- **`analytics`** — `StructuredEvents.Schema`, `track`, `AsyncActions`, app-module event composition.
- **`localization`** — `t\`...\``and`<Trans>`macros,`.po` flow.
- **`error-handling`** — `ErrorProvider` / `useError`, root `ErrorBoundary`, `Telemetry.captureError`, the `<Form>` catch, feature-store action errors.
- **`app-modules`** — `AppModule.Config`, `AppModuleRegistry.collect(...)`.
- **`utilities-reference`** — Directory of `U*` namespaces and where each helper lives.
- **`build-and-tooling`** — Turbo, pnpm catalog, Deno scripts, `.gen.ts` watchers, generated-code regeneration, Caddy, patches.
- **`run-template-generator`** — Running `pnpm generate` (the `@repo/template-generator` CLI) to scaffold a new package/app; pass `--yes`/`--dry-run` so the post-scaffold install prompt doesn't hang a non-TTY agent.
- **`lint-and-imports`** — Import group order, ESLint rules.
- **`testing`** — Vitest, co-located test files, mocking philosophy.
- **`backtest`** — How to backtest the skills system via the `reimplementer` subagent: workflow, spec authoring, audit checklist, candidate selection, result interpretation.
- **`skill-authoring`** — How to write/scope/organize skills: single responsibility, content that maximizes agent effectiveness (cut noise, keep rationale and contested-convention stances), description quality, decision-criteria framing, generalizing from the prompt, cross-referencing, keeping this index in sync.

## Ordering when implementing a feature

When a feature touches several layers, do the layers bottom-up so each compiles against what's below it:

1. Domain types (`@app-modules/<name>/models`)
2. Feature-store accessors / mutations / actions
3. Analytics schema entries
4. Overlays / shared components
5. Routes / pages
6. Translations are picked up automatically as `t\`...\`` strings appear

The `feature-recipes` skill walks through this in detail.

## Reading priority during reimplementation

When backtesting a reimplementation, load:

1. **`feature-recipes`** — to triage what kind of feature it is.
2. **The primary skill for that kind** (e.g. `routes-and-overlays` for a route, `forms` for a form, `ordered-router` for a wizard).
3. **`code-style`** + **`typescript-conventions`** + **`solid-components`** — always, for any TS/TSX (code-style and typescript-conventions for all `.ts`/`.tsx`; solid-components for `.tsx`).
4. **`utility-classes`** + **`styling`** — for any visible UI.
5. **`ui-primitives`** — before writing any new component; check if one exists.
6. **`icons`** — when any icon is involved (the invisible-character gotcha will bite otherwise).
7. **`api-and-data`** / **`state-management`** — if data fetching is involved.
8. **`error-handling`** — if any async action can fail (which is most of them).
9. **`analytics`** / **`localization`** — for any user-visible behavior.

Skip the rest unless they come up.

## Hidden gotchas to surface explicitly

When reimplementing, these are the patterns most likely to be missed without explicit knowledge:

1. **`D<Props>` is mandatory** — destructuring props without it breaks reactivity (`solid-components`).
2. **Icons are invisible PUA characters** — empty-looking spans often contain a real character (`icons`).
3. **Don't call a REST client from components** — wrap backend calls in a feature-store action; let network errors propagate to the app boundary (`api-and-data`, `state-management`).
4. **`for...of` over `forEach`** (`code-style`).
5. **Wrap callbacks in arrows; use block bodies when no return value** (`code-style`).
6. **Default to `null` for un-fetched arrays/objects** (`state-management`).
7. **`AsyncFn.deferrable(...)`** wraps actions called from multiple sites (`state-management`).
8. **Overlays auto-register via glob** — no manual import; `defaultResult` on the component for dismissal (`routes-and-overlays`).
9. **`<Form>` already handles errors and submit state** — don't track them yourself (`forms`).
10. **Analytics events declared first, called via `track`** — no string event names (`analytics`).
11. **OrderedRouter is for in-flow steps**, Solid Start routes are for URL pages (`ordered-router`).
12. **Utility classes (`text:`, `color:`, `p-`)** before module CSS (`utility-classes`).
13. **Static content lists go under `PropsProvider` as siblings**, not `<For each={items}>` over a data array. Only use `<For>` for dynamic / state-driven lists (`solid-components`).
14. **Default to `const` + derivation.** `let` only inside tightly-scoped utility leaves where mutation matters for performance. Don't mutate data structures (`push`/`sort`/`Object.assign`/etc.) either — build new values. `Readonly<T>` not added by convention — relies on no-mutation discipline (`code-style`).
15. **Don't hand-roll a named operation.** If it has a one-word name (sum, keyBy, groupBy, partition, sort, membership, ...), reach for the augmented global (`Object.groupBy`, `Object.fromEntries`, `toSorted`) or a `@repo/utils` helper — not a loop, accumulator, inline `reduce`, rank numbers, or `Set`/`.includes` (use `UArray.includesLiteral`). Add it to a `U*` namespace if missing. Bespoke nameless folds only (`code-style`, `utilities-reference`).
16. **`type`, not `interface`.** `type Props = UObject.Override<ComponentProps<"x">, { ... }>` is the modern convention — `interface Props extends ComponentProps<"x">` exists in older code but isn't the rule. `interface` is reserved for global / module augmentation (`typescript-conventions`).
17. **Component design has three shapes for variation**: variant/flag when the component owns behavior (invalid states unrepresentable — single union, not parallel booleans); slots when it's a template for caller-owned content; `Component.Preset` (e.g. `Spinner.Common`, `Link.External`) for same-base-with-defaults-baked-in (`solid-components`).
18. **Component extensions are separate from presets** and have their own shapes under the `Component.X` namespace: **child component** (lives inside base — `Card.Item`, `Form.Submit`), **associated wrapper / parent** (wraps base instances — `Detail.Layout`, `Constraints.Escape`), **specialized wrapper** (different input shape — `Link.Phone`, `Checkbox.WithLabel`), **conditional wrapper** (`Link.If`), **provider** (`Logo.Provider`, `<Base>.PropsProvider`) (`solid-components`).
19. **`Chainable` over options for utility modifiers.** Fluent interface (`UNumber.format.withSign.pad(4)(123)`) is the default. Modifiers that affect the output type or each other's types still work in `Chainable` with a custom type definition; only switch to options when the modifier's type depends on the function's subject (`typescript-conventions`).
20. **`${className}` must never be inside a `c(styles)\`...\`` scoped template** — it's not in the module, so it's silently dropped. Forward it in a chained `.c\`...\`` (`styling`).
21. **Reactive guards go in `createComputed`.** A synchronous `if (!variant) throw` in the body fires once and won't re-check when the value changes (`solid-components`).
22. **Don't write comments that restate the spec, task, or a convention.** Comment only intrinsic, durable, non-retrievable information (`code-style`).
23. **`Range(n).map(...)`** for array creation, **`for (const i of Range(n))`** for counted loops — not `Array.from({ length })` or a bare `for (let i…)` (`code-style`).
24. **`createSignal<T>()` with no args** when the initial value is `undefined` — don't pass `undefined` or widen to `T | undefined` (`state-management`).
25. **Component body order**: component-bound calls → generic context → feature stores → derivations → local state/UI controllers → lifecycle → refs. Event handlers stay inline (`solid-components`).
26. **Make invalid states unrepresentable** — discriminated unions over parallel optional/boolean fields whose combinations include nonsense (`design-principles`).
27. **Scope to one responsibility** — a function/type/option serves exactly its own concern; no hidden side effects, no options for adjacent concerns (`design-principles`).
28. **Extract by concept, not to shorten** — the gate is "is this a coherent, nameable concept?" Long single procedures are fine; reuse/testability only reinforce a concept, never justify extraction alone; don't dedupe coincidentally-similar code (`design-principles`).
29. **Fail fast on the unexpected** — when you hit a state/input you have no defined handling for (any cause: broken invariant, bad data, unhandled case), throw where you detect it rather than silently defaulting/degrading/falling through; `TODO`/`UFunction.todo` for unimplemented. Conditions you've decided how to handle are handled, not thrown (`design-principles`, `error-handling`).
30. **Functional core, imperative shell** — keep computation pure (values in, values out); push side effects (store writes, network, DOM) to the caller/edges. Don't bury an effect inside a compute function (`design-principles`).
31. **Name by intent, in domain vocabulary** — not by type or implementation; no `data`/`tmp`/numbered names; booleans as predicates, functions as verbs; and don't stutter the enclosing scope (`code-style`).
32. **ID types are tagged** — `Tagged<string, "Name">` from `@repo/utils/Tagged`, never bare `string`; qualify the tag for nested entities (`"PlaidItem.Institution"`) (`typescript-conventions`).
33. **Union-from-list lives at `Type.list`** — `export const list = [...] as const` nested under the type's namespace, type is `(typeof Type.list)[number]`; not a sibling const (`typescript-conventions`).
34. **`set*` is never a prop** — emit `on<Event>` (parent owns the setter) or use a controller; never pass a setter down (`solid-components`).
35. **Controller vs props+events** — lightest that works: internal state → `value`+`on<Event>` → controller. Escalate to a controller only when the parent must read the component's live state or drive it imperatively; pass it as `controller={...}` and default to `createController()` when uncontrolled (`solid-components`).
36. **`setStore` merges objects, doesn't replace** — pass a partial object to merge a few fields (no hand-spreading); `reconcile(obj)` to add/update a full object (drops stale keys, keeps fine-grained reactivity); set at an object's own path (not a deep path) to initialize it when it may be absent (`state-management`).
37. **Carry view-determining state in the URL** — when what a view shows depends on a selection/id (account, product, tab, flow step), put it in the URL (route/search param, read via `useParams`), not a signal/store. Makes the view reproducible by visiting a URL → testable in isolation, deep-linkable, refresh-durable (`routes-and-overlays`; flows thread params via `next({ params })` — `ordered-router`).
38. **Narrow, don't assert — and don't cast what's already valid** — prove facts via type-predicate helpers (`UArray.hasLengthOf.atLeast(arr, 1) && arr[0]` → `T`, not `arr[0]!`) instead of `!`/`as`; and never add `as` to an expression that already has the right type — a redundant cast just disables checking and masks drift. Type system as ally, not adversary (`typescript-conventions`).
39. **Derive types from their source** — `keyof typeof overlayMap`, `track` from the event schema, `(typeof Type.list)[number]` — never hand-maintain a union restating values defined elsewhere (`typescript-conventions`).
40. **Sort with `Compare.comparator(selector)`** — not a hand-written `(a, b) => ...`; array of selectors for multi-key, `Compare.order.asc/.desc` for null ranking; `[...arr].sort(...)` (don't mutate) (`code-style`).
40. **Push complexity into the abstraction** — take the harder implementation for the simpler/safer interface; deep modules, not shallow pass-throughs — but only when it buys real caller benefit, not gold-plating (`design-principles`).
41. **Single source of truth** — define each fact once, derive everything else (types, shapes, domain model, runtime state, URL state); any hand-kept copy of an existing definition is a smell, down to the smallest (`design-principles`).
42. **Don't repeat the scope's context in a name** — `user.name` not `user.userName`, `Color.fromHex` not `Color.colorFromHex`. Feature-store mutations/actions are never `set`-prefixed (`update`, not `setUpdate`) (`code-style`, `state-management`).
43. **Normalize structured edits to their invariant** — changing an ordered/grouped artifact (config block, registry, generated list)? Re-derive the whole thing from `(contents + change)` so it's idempotent and self-healing — don't compute an insertion index. Store working data in the shape you read/write, so there's no `toX`/`fromX` layer (`design-principles`, "Normalize to the invariant").
44. **Take the narrowest input** — a function takes the slice it touches, not the broad container (whole parsed file, god object) it came from. Parse/unwrap and reassemble in the caller (the shell); the transform takes the slice and returns the slice (`design-principles`, "Take the narrowest input").
45. **Generated code is regenerated, never edited** — a `GENERATED`/`DO NOT EDIT` header, `/* GENERATED */` prefixes, or a sibling `X.gen.ts`/`X.template.ts` marks derived output. Fix the generator or its inputs and let `apps/generators` rewrite it; don't patch the output, even one line (`build-and-tooling`).
