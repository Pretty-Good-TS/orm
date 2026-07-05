---
name: feature-recipes
description: End-to-end recipes for common feature shapes — adding a page, an overlay, a feature-store action, a shared component, a utility helper. Use as the starting point for any non-trivial implementation; it points at the right specialized skills for each step.
---

# Feature recipes

Each recipe is a **checklist** of files to create/edit and which skill to consult for each step, ordered top-to-bottom. When a step says "see X skill," consult that file for the exact template.

## Recipe: Add a new page

For a new route that renders a screen.

1. **Pick the file path** — see `routes-and-overlays`.
   - Public auth page → `apps/<app>/src/routes/(auth)/<name>.tsx`
   - Authenticated app page → `apps/<app>/src/routes/(authenticated)/(ONBOARDED)/<name>.tsx`
   - Other → match the existing route tree.
2. **Write the route component** (default export). Use the template in `routes-and-overlays`. Wrap in `<PageLayout title back>` from `@repo/ui/layout/PageLayout` (see `ui-primitives`).
3. **Add `<Title>`** with a translated string.
4. **Add an `onMount` analytics impression** — declare the event first in `analytics/events.ts` (see `analytics`), then fire `track.<branch>("impression")`.
5. **Localize all visible strings** with `t\`...\``/`<Trans>`(see`localization`).
6. **Layout the page with utility classes** — `column`, `row-center`, `expand`, `p-<n>`, `text:regular`, `color:moderate` (see `utility-classes`).
7. **Pick UI primitives**, don't author new ones — `Button`, `Card`, `Detail`, `ListTile`, `Alert` (see `ui-primitives`).
8. **If the page reads data**: pull it from an existing feature-store hook. If the data doesn't exist yet, follow "Add a feature-store action" first.
9. **If the page mutates data**: dispatch via the feature-store's action; don't call the backend directly from the route component.

## Recipe: Add a multi-step flow

For a wizard / onboarding / application flow with multiple ordered pages.

1. **Set up the parent route** at `apps/<app>/src/routes/<base>.tsx` — `<OrderedRouter location onComplete>` wrapping `<Route>` definitions. See `ordered-router`.
2. **Author each step** as a normal Solid Start route file matching the `Route path`. Inside each step, use `useOrderedRouter()` and call `orderedRouter.pageController.next()` on continue.
3. **Use `PagesLayout`** as the chrome layout for the standard progress UX.
4. **Branch with `<Show>`/`<Switch>`+`<Match>`** at the OrderedRouter definition site to disable/skip steps based on state.
5. **Path params**: if a step path has `:param`, pass `{ params: {...} }` to `next()`.
6. **Analytics impressions** on each step's mount, just like a regular page.
7. **`onComplete`** typically does `AppRouter.replace("/dashboard")` or similar.

## Recipe: Add an overlay (modal/sheet)

For a confirmation, settings change, or any flow that resolves to a value.

1. **Place the file** at `apps/<app>/src/overlays/<domain>/<Name>.tsx` (or co-located `routes/.../<Name>.overlay.tsx`).
2. **Use the overlay template** from `routes-and-overlays` — `declare namespace Foo { Props }`, `function Foo({...}: D<Foo.Props>)`, `useOverlay(Foo)`, `export default Foo`.
3. **Set `Foo.defaultResult = ...`** if the overlay resolves to a meaningful value when dismissed (typically `false`/`undefined`).
4. **If it's a form**: wrap the body in `<Form onSubmit={handleSubmit(...)}>` and use `<Form.Submit>` — see `forms`.
5. **If it's a confirmation**: use `<LoadableButton>` with `text={{ pending, success }}` and `LoadableButton.afterSuccess(() => overlay.close(result))`.
6. **Open it** from the parent component:
   ```ts
   const overlays = useOverlaysController();
   const result = await overlays.open("<domain>/<Name>", { ...props }).result;
   ```
7. **Add analytics** for the open / submit actions if user-visible (declare in `analytics/events.ts`).
8. The overlay map glob picks up the new file automatically — no manual import edit needed.

## Recipe: Add a feature-store accessor + action

For new state that needs to be reactive across the app.

1. **Pick the feature file.** Open `apps/<app>/src/state/features/<feature>.ts`. **Don't make a new feature file unless the slice is genuinely new** — extend an existing one.
2. **Extend `initialState`** with the new field. Default un-fetched data to `null`, not `[]`/`{}`.
3. **Add an accessor.** If the data is fetched lazily, use `attachAction`:
   ```ts
   newThing: attachAction(
     () => store.newThing,
     () => actions.fetchNewThing(),
     () => () => store.newThing != null,    // optional: loaded check
   ),
   ```
4. **Add the mutation** (sync state writer) — `mutations.setNewThing(value)` calling `setStore("newThing", reconcile(value))`.
5. **Add the action**:
   ```ts
   fetchNewThing: AsyncFn.deferrable(async () => {
     const { data } = await api.someThing.GET({});
     return () => mutations.setNewThing(data);
   }),
   ```
   See `state-management` for `AsyncFn.deferrable` and `api-and-data` for how the backend call is made.
6. **Wire analytics inside the action** — `track.<branch>("attempt")` at the top, `("success")` after, `("failure", { errors })` in `.catch`.
7. **Consume from a component**:
   ```ts
   const [things] = useThings();
   things.newThing(); // accessor (triggers fetch if attached)
   things.newThing.loading(); // bool accessor
   ```
8. **For domain types**, define / extend in `@app-modules/<name>/models`, not inline.

## Recipe: Add a shared component (UI library)

For something visible in more than one place.

1. **Place** at `packages/ui/src/<domain>/<Name>.tsx` (and `Name.module.scss` next to it).
2. **Write the component** following `solid-components` — the `D<Props>` shape, `declare namespace`, default export, sub-components, prop providers, and variant-vs-slot-vs-preset design all live there.
3. **Style** with utility classes first, module CSS for the rest — see `styling` and `utility-classes`.
4. **Accept `class?: string`** and pass it through (in a `.c\`...\``chain — see`styling` on class-c scoping).
5. **Check `ui-primitives` first** — compose an existing primitive rather than authoring a new one when one fits.
6. **Test** only if there's conditional logic worth pinning down — see `testing`.

## Recipe: Add an app-module (cross-app feature surface)

When a feature with overlays + analytics + state needs to be available in multiple apps.

1. **Copy `packages/app-modules/<existing-small>/`** as the template.
2. Set `name` to `@app-modules/<new>`; keep `exports` as `{ ".": "./src/index.ts", "./*": "./src/*.ts" }`.
3. **Layout**:
   ```
   src/
   ├── config.ts                 # default export satisfying AppModule.Config
   ├── analytics/events.ts       # StructuredEvents.Schema
   ├── overlays/index.ts         # overlayMap
   ├── overlays/<Foo>.tsx
   ├── state/<feature>.ts        # optional, feature-store layer
   ├── components/               # optional
   └── errors.ts                 # optional
   ```
4. **Wire it into each consuming app** by adding it to `apps/<app>/src/app-modules.ts` inside `AppModuleRegistry.collect(...)` — see `app-modules`.
5. **Add a shortcut** to root `package.json` scripts: `"app-modules/<new>": "pnpm --filter @app-modules/<new>"`.

## Recipe: Add a utility helper

When you need a reusable function.

1. **Check `utilities-reference`** for the right module — there's almost certainly one already.
2. If genuinely missing:
   - **Pure / no DOM**: add to `@repo/utils` in the namespace that fits (`UArray`, `UString`, etc.). If no namespace fits, only then create a new module file `packages/utils/src/<Name>.ts`.
   - **Browser-only**: add to `@repo/utils-client` similarly.
   - **Solid-aware**: add to `@repo/utils-solid`.
3. **Follow the namespace pattern**:
   ```ts
   namespace UFoo {
     export type X = ...;
     export const fn = ...;
   }
   export default UFoo;
   ```
4. **Add a test** in `_test_/<Name>.test.ts` (or `<Name>.test.ts` next to it) — see `testing`.
5. **Update `deno.gen.ts` exports** by running `pnpm dev` (the `.gen.ts` watcher regenerates `deno.jsonc`).

## Recipe: Add a new translatable string

Whenever you write user-facing text.

1. **Strings**: `t\`...\``(no JSX inside) — see`localization`.
2. **JSX**: `<Trans>...</Trans>`.
3. **No string concatenation** — interpolate inside one template (`t\`Hello ${name}\``), don't `t\`Hello \` + name`.
4. Translation IDs are derived from the source string automatically; no manual ID needed.

## Triage decision tree

When you don't know where a change should go:

```
Is the change user-visible?
├── Yes
│   ├── Is it tied to a URL? → Recipe: Add a new page
│   ├── Is it a multi-step flow? → Recipe: Add a multi-step flow
│   ├── Is it a modal/sheet? → Recipe: Add an overlay
│   └── Is it a reusable visual block? → Recipe: Add a shared component
└── No
    ├── Is it data/state? → Recipe: Add a feature-store accessor + action
    ├── Is it a pure helper? → Recipe: Add a utility helper
    ├── Is it a tracked event only? → see `analytics`
    └── Is it tooling/build/codegen? → see `build-and-tooling`
```

Whenever a recipe says "see X skill," that skill has the exact template — fill it in rather than improvising.

## Cross-skill ordering for full features

A representative "add a user-facing flow that fetches and mutates data" feature touches:

1. `@app-modules/<name>/models/<Domain>.ts` — domain type / normalizer (if new).
2. `apps/<app>/src/state/features/<feature>.ts` — accessors, mutations, actions.
3. `apps/<app>/src/analytics/events.ts` — events schema additions.
4. `apps/<app>/src/overlays/<domain>/<Overlay>.tsx` — overlay (if needed).
5. `apps/<app>/src/routes/<path>.tsx` — route (if a page).
6. `@repo/translations/src/locales/*.po` — gets regenerated as new strings appear.

Do them in that order — types first, state next, surfaces last — so each layer compiles against the layer below it.
