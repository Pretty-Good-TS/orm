---
name: routes-and-overlays
description: Solid Start file-based routing and solid-overlays usage — route file naming, layout guards, overlay registration, useOverlay / useOverlaysController. Use when adding pages, route guards, modals, or sheets.
---

# Routes and overlays

For **multi-step linear flows** (wizards, onboarding) use `OrderedRouter` _inside_ a Solid Start route — see `ordered-router`. This skill covers the URL-level routing and the modal/sheet overlay system.

## Routes (Solid Start, file-based)

### Path → file mapping

```
apps/<app>/src/routes/
├── index.tsx                          # /
├── dashboard.tsx                      # /dashboard
├── dashboard/index.tsx                # /dashboard (when dashboard/ has children)
├── (auth).tsx                         # group layout (no path segment)
├── (auth)/login.tsx                   # /login   (rendered inside (auth).tsx)
├── [partner].tsx                      # /:partner
├── [[partner]].tsx                    # /:partner? (optional)
├── [...rest].tsx                      # /* catch-all
└── [...404].tsx                       # 404 fallback (catch-all at root)
```

Conventions:

- **`(group).tsx`** — a layout file. The same name as a folder makes the folder render _inside_ the layout via `props.children`. Use this for route guards, shared chrome, or authenticated wrappers.
- **`[param].tsx`** — `useParams()` exposes the value.
- **`[[param]].tsx`** — optional segment; `useParams()` may return `undefined`.
- **`[...rest].tsx`** — catch-all; `useParams().rest` is the trailing path.
- **`name(suffix).tsx`** — `(suffix)` is dropped from the URL (e.g. `dashboard(redirect).tsx` → `/dashboard`). Used to disambiguate two files producing the same path.
- **Nested groups** — `(authenticated)/(ONBOARDED).tsx` — status guards stack.

### Route file (leaf page) template

```tsx
import { onMount } from "solid-js";
import { Title } from "@solidjs/meta";

import Trans from "@repo/localization/jsx.macro";
import t from "@repo/localization/string.macro";

import { track } from "~/analytics/client";

export default function DashboardIndex() {
  onMount(() => {
    track.dashboard.index("impression");
  });

  return (
    <main>
      <Title>
        <Trans>Dashboard</Trans>
      </Title>
      {/* content */}
    </main>
  );
}
```

The route component is always the **default export**. Solid Start picks it up via `FileRoutes` in `app.tsx`.

### Layout file (guard) template

```tsx
import { createEffect, Show } from "solid-js";
import { RouteSectionProps } from "@solidjs/router";

import Spinner from "@repo/ui/loaders/Spinner";
import AppRouter from "@repo/utils-solid/AppRouter";

import { useUser } from "~/state/features/user";

export default function AuthenticatedLayout({
  children,
}: D<RouteSectionProps>) {
  const [user] = useUser();

  createEffect(() => {
    if (user.authenticated() === false) {
      AppRouter.replace("/login");
    }
  });

  return (
    <Show when={user.authenticated()} fallback={<Spinner.Common />}>
      {children}
    </Show>
  );
}
```

Notes:

- The layout's `children` is the matched child route's component.
- Use `createEffect` for redirects so the side effect runs reactively and `AppRouter.replace` doesn't fight hydration.
- `<Show when={...}>` ensures the child only renders once the guard passes — prevents the child from making API calls in a not-yet-authenticated state.
- `AppRouter` (from `@repo/utils-solid/AppRouter`) wraps `@solidjs/router` — use it for `replace`/`push`/`pathname` so behavior is consistent across SSR/SPA modes.

### Navigation from inside a component

```tsx
import AppRouter from "@repo/utils-solid/AppRouter";

AppRouter.push("/dashboard");
AppRouter.replace("/login");
AppRouter.pathname; // current pathname (accessor)
```

For links, use `Link` from `@repo/ui/navigation/Link` (or `A` from `@solidjs/router` for raw cases).

### 404

`routes/[...404].tsx` handles unmatched paths. Use `HttpStatusCode` from `@solidjs/start` to set the response status during SSR.

## Carry view-determining state in the URL

When _what a view shows_ depends on a selection or identifier — which account, which product, which tab, which step of a flow — put that value in the **URL** (a route param or search param) and read it back with `useParams` / the location, rather than holding it in a signal/store the view receives some other way.

```tsx
// Good — the page's subject lives in the URL; it reads its own dependency
// routes/(...)/credit-account/[accountId]/details.tsx
const params = useParams<{ accountId: string }>();
const account = () => creditLines.byId(params.accountId as CreditLine.Id);

// Avoid — the page depends on a selection held in a shared signal it can't
// see in the URL; the page can't be reached or rendered without replaying
// whatever set that signal.
const account = () => selectedAccount();
```

Why this is the default for selection/navigation state:

- **Testability** — the URL fully determines the view, so any state is reproducible by _visiting a URL_. A page or step can be rendered and exercised in isolation at its URL — in tests, in `verify`/`run`, in manual QA — without reconstructing the in-memory state (or replaying the steps) that would otherwise lead there. State in a signal is reachable only by driving the app to it; state in the URL is reachable by typing it.
- **Durable across refresh / back-forward**, and **deep-linkable / shareable**.
- **No prop-drilling or cross-view shared mutable state** — the param _is_ the dependency; any view that needs it reads the URL.

Boundaries: route params/search are untyped strings — narrow/normalize at the read site (`as CreditLine.Id`, `Subscription.Tier.defaulted(...)`). Don't put sensitive data in the URL. State that's purely local to one view and not worth resuming stays component-local. Multi-step flows are the most common case — see `ordered-router` for threading params as the flow advances.

## Overlays (solid-overlays)

Overlays are modals, sheets, drawers — anything that renders on top of the page and resolves to a value. The system is set up once at `apps/<app>/src/overlays/index.tsx`, which:

1. Globs all `overlays/**/*.tsx` and any `routes/**/*.overlay.tsx`.
2. Merges them with `appModules.overlayMap`.
3. Exports `OverlaysProvider`, `useOverlay`, `useOverlaysController`, etc.

### Adding a new overlay

**1. Create the file.** Put it at `apps/<app>/src/overlays/<domain>/<Name>.tsx` (or co-locate at the route with `<Name>.overlay.tsx`).

```tsx
import Trans from "@repo/localization/jsx.macro";
import t from "@repo/localization/string.macro";
import Button from "@repo/ui/buttons/Button";
import LoadableButton from "@repo/ui/buttons/LoadableButton";
import ModalHeader from "@repo/ui/overlays/ModalHeader";

import { useOverlay } from "..";

declare namespace ConfirmDelete {
  type Props = {
    itemId: string;
  };
}

function ConfirmDelete({ itemId }: D<ConfirmDelete.Props>) {
  const overlay = useOverlay(ConfirmDelete);

  return (
    <div>
      <ModalHeader title={t`Are you sure?`} />
      <div class="color:moderate my-2">
        <Trans>This action cannot be undone.</Trans>
      </div>
      <div class="column-center mt-3">
        <LoadableButton
          as={Button}
          variant="destructive"
          size="large"
          onClick={async () => {
            await deleteItem(itemId);
            LoadableButton.afterSuccess(() => {
              overlay.close(true);
            });
          }}
          text={{ pending: t`Deleting...`, success: t`Deleted` }}
        >
          <Trans>Delete</Trans>
        </LoadableButton>
        <Button
          variant="secondary"
          size="large"
          onClick={() => {
            overlay.close(false);
          }}
        >
          <Trans>Cancel</Trans>
        </Button>
      </div>
    </div>
  );
}

ConfirmDelete.defaultResult = false;

export default ConfirmDelete;
```

**2. Regenerate the overlay glob.** The `/* GENERATED */` entries in `apps/<app>/src/overlays/index.tsx` are produced by a generator that watches the glob — re-run dev (or the relevant `.gen.ts`) and the new file appears.

**3. That's it for registration** — no manual route map edit.

### Opening an overlay

```tsx
import { useOverlaysController } from "~/overlays";

function SomeComponent() {
  const overlays = useOverlaysController();

  return (
    <Button
      onClick={async () => {
        const confirmed = await overlays.open("confirmDelete/ConfirmDelete", {
          itemId,
        }).result;
        if (confirmed) {
          // ...
        }
      }}
    >
      Delete
    </Button>
  );
}
```

The first arg is the path under `overlays/` (without `.tsx`). It's typed via `OverlayKey`. The second arg is the overlay's props. `.result` is a promise that resolves to whatever `overlay.close(value)` was called with — or `defaultResult` (or `undefined`) if dismissed.

### Inside an overlay

```ts
const overlay = useOverlay(MyOverlay); // identifies *this* overlay instance
overlay.close(result); // close with a value
overlay.close(); // close with defaultResult / undefined
```

### Default result

If an overlay can be dismissed (backdrop click, escape), declare its `defaultResult` so the awaiting caller gets a meaningful value:

```ts
ConfirmDelete.defaultResult = false;
```

### Layout

The default layout is `ModalSheetLayout` (from `@repo/ui/overlays/ModalSheetLayout`). Override per-overlay by exporting a `Layout` from the file.

`ModalHeader` (`@repo/ui/overlays/ModalHeader`) renders the title strip with a close button.

### Cross-app overlays

Overlays that belong to a feature shared across apps live in `@app-modules/<name>/overlays/` and are registered in the module's `overlayMap`. The app picks them up automatically when it registers the module via `AppModuleRegistry` (see `app-modules` skill).

## Don't

- Don't navigate with `window.location.href = ...` — use `AppRouter.push`/`replace`.
- Don't roll your own modal system — `solid-overlays` is set up and handles backdrop, focus trap, escape, animation.
- Don't put route-guard checks inside the page component — they belong in the layout file that wraps the route group, so they run once for the whole group.
- Don't call `overlay.close()` from inside an async action before `LoadableButton.afterSuccess` has run, or the success animation gets clipped.
- Don't import an overlay component directly to render it — open it via `useOverlaysController()` so it goes through the overlay layer.
