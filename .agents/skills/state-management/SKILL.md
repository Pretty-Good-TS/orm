---
name: state-management
description: How state, signals, and async data flow are modeled — Solid signals, feature-store, AsyncFn, createAsync. Use when adding state, wiring API calls, or composing reactive code.
---

# State management

## Layers, in order of preference

When you need state, ask in this order — only fall back to the next layer if the current one can't express it:

1. **Local signal / memo / store** inside the component owning the state.
2. **Context provider** (`createContext`) for state shared by a subtree.
3. **Feature Store** (`@rock-solid/feature-store`) for app-wide reactive state with structured actions.
4. **External state** (Statsig, cookies, URL) when state must outlive the app or be shared cross-tab.

Reach for a feature store only when state must be shared across routes/components or outlive a component; state used by one component subtree stays local.

For state that _determines what a view shows_ — a selected id, product, tab, flow step — prefer the **URL** over a signal/store, so the view is reproducible by visiting a URL (testable, deep-linkable, refresh-durable). See `routes-and-overlays` ("Carry view-determining state in the URL").

## Solid primitives

Standard Solid imports:

```ts
import {
  createSignal,
  createEffect,
  createComputed,
  createMemo,
  createContext,
  useContext,
  batch,
  untrack,
  onMount,
  onCleanup,
  Show,
  For,
  Index,
  Switch,
  Match,
} from "solid-js";
import { createStore, reconcile } from "solid-js/store";
```

- `createSignal` for scalar reactive values.
- `createMemo` for derived values that are read more than once or are expensive.
- `createEffect` for side effects that run when their reads change. `createComputed` for sync side effects that must run before render.
- `createStore` + `reconcile` for objects with many keys when you want fine-grained subscriptions and the ability to merge updates.

Use `batch(() => { setA(...); setB(...) })` when multiple signal updates should propagate together.

### `setStore` merges objects — it doesn't replace

When the last argument to `setStore` is an object, Solid **shallow-merges** it into the existing value at that path. It sets the keys present in the object and leaves every other key untouched — **setting an object never removes properties.**

```ts
// store.user is { name: "Jane", email: "j@x.com", verified: true }

// Merges — updates name, leaves email and verified intact.
setStore("user", { name: "Jane R." });

// Don't hand-merge for what setStore already does
setStore("user", (u) => ({ ...u, name: "Jane R." })); // unnecessary
```

Consequences to keep straight:

- **Partial update of a few fields → pass the changed subset; let `setStore` merge.** Don't hand-spread (`{ ...existing, ...changes }`) for what merge already does.
- **Adding or updating a full object → use `reconcile(obj)`, not a bare object.** When you're writing a whole entity (replacing or inserting one), pass `reconcile(newObject)`. Reconcile diffs the new value against what's there: it applies the complete new shape — _removing_ keys no longer present (which a bare-object merge can't do) — while preserving fine-grained reactivity, so only the leaves that actually changed notify. A bare object is for a deliberate _partial_ merge; a full object goes through `reconcile`.

  ```ts
  // Full entity — reconcile so stale keys drop and reactivity stays fine-grained
  setStore("byId", thing.id, reconcile(thing));
  setStore("pii", reconcile(user.pii));

  // Partial — merging a couple of fields, bare object is right
  setStore("user", { name: "Jane R." });
  ```

- **Use it to initialize a possibly-absent object.** Setting an object at its own path creates it if it doesn't exist yet. In that case you **can't** set through a full deep path — path-setting requires every parent object to already exist — so set at the level where the object would be created:

  ```ts
  // store.byName[category] may be undefined. Set at that level to create it.
  setStore("byName", category, { [name]: value }); // creates byName[category] if absent, merges if present

  // Wrong when byName[category] is undefined — the deep path needs it to exist
  setStore("byName", category, name, value); // no-op / error if byName[category] isn't there
  ```

### `createSignal` with no initial value

When the initial value is `undefined`, **call `createSignal()` with no arguments**. Don't pass `undefined` explicitly, and don't widen the generic:

```ts
// Good — type is inferred as Signal<T | undefined>, initial value is undefined
const [selected, setSelected] = createSignal<Item>();

// Avoid
const [selected, setSelected] = createSignal<Item | undefined>(undefined);
```

Solid's `createSignal` signature handles the no-arg case: passing no argument gives you a `Signal<T | undefined>` where `T` is the supplied generic. Re-stating `| undefined` and passing `undefined` is redundant noise.

## `@repo/signals` package

This package wraps common signal patterns. Reach for these instead of rolling your own:

- **`createAsync(fn, defaultValue?)`** — async resource with `.loading`, `.error`, `.errored`, `.invalidate()` (`invalidate.listen()` makes it re-run). Default value is returned before resolution. See `packages/signals/src/createAsync.mts`.
- **`createPrevious(accessor)`** — the previous value of a signal.
- **`createDelayed(accessor, ms)`** — debounced read.
- **`createUpdate()`** — an event-style signal you `.listen()` to and `.bump()` to invalidate.
- **`createIsClient()`** — hydration-safe `isServer` access.
- **`createId()`**, **`createRetained(...)`**, **`createCountdown(...)`**, **`createTimeoutSwitch(...)`**, **`createUpdateInterval(...)`**, **`createLog(...)`** — see filenames in `packages/signals/src/` for the rest.

## `@repo/utils-solid` package

Reactive utilities that aren't quite "signals":

- **`USolid.useContext(Context)`** — `useContext` with a clearer missing-provider error.
- **`UAccessor`**, **`StorePair`** — accessor/setter pair helpers.
- **`UOwner`** — owner / dispose helpers.
- **`AppRouter`** — wrappers around `@solidjs/router`.
- **`Debug`** — context-stack-aware `console.log` for traceable logs.
- **`createPropsProvider`** — typed prop-providing wrappers.

Import the specific module: `import USolid from "@repo/utils-solid/USolid"`. Don't import the barrel index unless you need many at once.

## Feature Store (`@rock-solid/feature-store`)

App-wide reactive state with structured access patterns. A feature is a named slice with three kinds of members:

- **Accessors** — memoized derived getters (selectors).
- **Mutations** — synchronous state setters.
- **Actions** — async functions that orchestrate mutations and side effects.

Full template (matches the shape used across the repo):

```ts
import { batch } from "solid-js";
import { reconcile } from "solid-js/store";
import FeatureStore from "@rock-solid/feature-store";

import Thing from "@app-modules/<name>/models/Thing";
import AsyncFn from "@repo/utils/AsyncFn";

import { track } from "~/analytics/client";

const initialState = {
  byId: {} as Record<Thing.Id, Thing>,
  allIds: null as Thing.Id[] | null,
};

export const { useThings } = FeatureStore.init("Things", initialState).setup(
  ([store, setStore], { attachAction, wrap, once }) => {
    const accessors = wrap
      .accessors({
        all: attachAction(
          () => store.allIds?.map((id) => store.byId[id]!),
          () => actions.fetchAll()
        ),
        byId: (id: Thing.Id) => store.byId[id],
      })
      .finalize();

    const mutations = wrap
      .mutations({
        one(thing: Thing) {
          setStore("byId", thing.id, reconcile(thing));
        },
        many(things: Thing[]) {
          batch(() => {
            for (const thing of things) mutations.one(thing);
            setStore(
              "allIds",
              things.map((t) => t.id)
            );
          });
        },
      })
      .finalize();

    const actions = wrap
      .actions({
        async fetchAll() {
          const { things } = await api.things.GET({});
          mutations.many(things.map(Thing.normalize));
        },
      })
      .finalize();

    return { accessors, mutations, actions };
  }
);
```

Consume from a component:

```tsx
const [things, setThings] = useThings();

things.all(); // accessor (auto-fetches via attached action)
things.all.loading(); // bool accessor while pending
things.all.peek(); // read without triggering fetch
things.byId(id); // parameterized accessor

setThings.fetchAll(); // call an action explicitly
setThings.one(updated); // mutations are on the setter
```

Pattern notes:

- **Never prefix a mutation or action with `set`.** Everything under `mutations`/`actions` exists to change state, and they're accessed through the `setX` half of the pair (`setThings.update(...)`) — so the `set` is already implied twice over. Name them by the operation: `update`, `one`, `many`, `fetchAll`, `makePayment`, `login` — never `setUpdate`, `setItems`. (General rule: don't repeat context the scope supplies — see `code-style`.)
- **State shape**: default un-fetched arrays/objects to `null`, not `[]`/`{}`. `null` means "not fetched yet"; `[]` is a legitimate "fetched and empty." Accessors typically map `null → loading, [] → empty, [...things] → data`.
- **`attachAction(accessor, action, optionalLoadedCheck?)`** marks an action as responsible for loading the accessor's data. It deduplicates concurrent reads via `pendingCache`, adds `.loading()` and `.peek` to the accessor, and triggers the action on first read. The optional third arg is `(...args) => (result) => boolean` — used to decide whether a cached read already counts as loaded.
- **`AsyncFn.deferrable(...)`** wraps an action so its state commit is decoupled from its body. The body returns an _applier_ function; the caller awaits the action to get the applier, runs a UI moment (success animation, transition, hand-off) that shouldn't be cut short, and then calls the applier to commit state. The canonical case is auth: `login` returning before `setStore("authenticated", true)` runs gives the success checkmark a chance to play before the route guard navigates away. See `api-and-data` for the body shape. Default to a plain arrow function for actions and reach for `deferrable` only when an immediate state commit would interrupt something the user needs to perceive.
- **`once("key", fn)`** registers a one-time side effect, useful for `accessors.events().on(...)` subscriptions and analytics setup.
- **`.with(otherLayer)`** before `.setup` composes another feature layer onto this one (typically used for `@app-modules/*` layers that contribute accessors/mutations).
- **`FeatureStore.Provider`** must wrap the app root (already set up in `apps/<app>/src/app.tsx`). Don't add another.
- Errors thrown from actions flow to the configured `ErrorContext` (set in app boot via `FeatureStore.configure(...)`).

For features shared across multiple apps, define the layer in an `@app-modules/*` package and register it via `AppModuleRegistry` (see `app-modules` skill).

## Async patterns

- **Inside a feature store action**: `async`/`await` the backend call, then commit via mutations — see `api-and-data` for how calls are made. `better-result`'s `Ok`/`Err` is fine when railway-oriented composition reads cleaner.
- **Inside a component for one-off async data**: `createAsync(() => fetchSomething(token()))`.
- **`AsyncFn.deferrable()`** from `@repo/utils/AsyncFn` only when the action's state commit needs to wait for a UI moment (animation, transition) before its downstream effects fire — typically auth state changes that would trigger navigation. The action returns an applier function the caller invokes when ready. See `api-and-data` for the body shape.

## Cross-cutting analytics

When state mutations should fire analytics, do it in the action layer, not in components. The `@app-modules/common` and `@app-modules/core` packages set up the analytics event schema that apps merge in.

## Don't

- Don't `useContext` without a provider — call sites should be able to assume non-null.
- Don't fire side effects from `createMemo` — memos must be pure.
- Don't subscribe to a signal inside a Promise `.then` callback — the subscription escapes the reactive root. Read the signal synchronously first.
- Don't store derived state in a signal that can be computed from upstream signals — use `createMemo`.
- Don't mutate store objects directly — go through `setStore(...)` or `reconcile`.
- Don't hand-spread (`{ ...existing, ...changes }`) for a partial update — `setStore` already merges objects.
- Don't write a full object to the store as a bare value — use `reconcile(obj)` so stale keys drop and reactivity stays fine-grained. Bare objects are for partial merges only.
