---
name: ordered-router
description: The OrderedRouter system for multi-step flows (onboarding, signup, application wizards) — Route definitions, createRouterLocation, useOrderedRouter, PagesLayout, page controllers. Use when building or modifying a multi-step linear flow.
---

# OrderedRouter

`OrderedRouter` (from `@repo/ui/navigation/OrderedRouter`) is a **flow router** for ordered, linear, possibly-branching multi-step screens. It sits _inside_ a Solid Start route (the Solid Router still controls the URL) and decides which sub-page is active based on the URL and a declarative `<Route>` tree.

Use it for wizards, onboarding, signup, application flows — anywhere you have "page 1 → page 2 → page 3" with progress/back/next semantics. **Don't** use it for top-level navigation; that's Solid Start's file-based routing.

## When to reach for it

| Need                                             | Reach for                       |
| ------------------------------------------------ | ------------------------------- |
| URL-level page (`/dashboard`, `/login`)          | Solid Start route file          |
| Modal/sheet                                      | solid-overlays (`useOverlay`)   |
| Linear multi-step flow with progress, back, next | **OrderedRouter**               |
| Carousel inside one page                         | `createPageController` directly |

If a flow has more than ~3 ordered steps and they need to know about each other (back, next, completion), it belongs in OrderedRouter.

## Architecture

```
Solid Start route file (apps/<app>/src/routes/.../start.tsx)
  └─ <OrderedRouter location={...} onComplete={...}>
       ├─ <Route path="/" component={Header}>           ← wraps everything
       │    └─ <Route path="/" component={PagesLayout}> ← shared chrome (progress bar etc.)
       │         ├─ <Route path="/step-1" component={Step1Page} />
       │         ├─ <Route path="/step-2" component={Step2Page} />
       │         └─ <Route path="/step-3" component={Step3Page} />
       │    </Route>
       │  </Route>
       │
       └─ Each leaf Route renders inside the chrome layouts, in the declared order.
```

`<Route>` is **not** a Solid Router `<Route>` — it's `@repo/ui/navigation/OrderedRouter/Route`. The components form a flat ordered list (depth-first by source order). Branches via `<Show>` / `<Switch>`+`<Match>` work — disabled/excluded routes are skipped.

## Setup (the parent route file)

```tsx
import { Match, Show, Switch } from "solid-js";
import { RouteSectionProps } from "@solidjs/router";

import Constraints from "@repo/ui/layout/Constraints";
import { createRouterLocation, Route } from "@repo/ui/navigation/OrderedRouter";
import PagesLayout from "@repo/ui/navigation/OrderedRouter/layouts/PagesLayout";
import OrderedRouter from "@repo/ui/navigation/OrderedRouter/OrderedRouter";
import AppRouter from "@repo/utils-solid/AppRouter";

import BrandedHeader from "~/components/BrandedHeader";

export default function StartFlowLayout({ children }: D<RouteSectionProps>) {
  const location = createRouterLocation("/dashboard/something/start");

  return (
    <Constraints.PropsProvider maxWidth="800px">
      <OrderedRouter
        location={location}
        onComplete={() => {
          AppRouter.replace("/dashboard");
        }}
      >
        <Route path="/" component={BrandedHeader}>
          <Route path="/" component={PagesLayout}>
            <Route path="/intro" component={() => children} />
            <Route path="/details" component={() => children} />
            <Route
              path="/select-plan"
              component={() => children}
              disabled={!planAvailable()}
            />
            <Route path="/confirm" component={() => children} />
          </Route>
        </Route>
      </OrderedRouter>
    </Constraints.PropsProvider>
  );
}
```

Key pieces:

- **`createRouterLocation(baseUrl)`** — adapter that bridges OrderedRouter to `AppRouter` (Solid Router). `baseUrl` can be a string or `() => string`. Routes' `path` props are appended to it.
- **`<OrderedRouter location onComplete>`** — `onComplete` fires when the last route advances (`pageController.next()` from the last step).
- **`<Route path component>`** — declarative route. The `component` prop is the page (or a layout that renders `children`).
- **`component={() => children}`** is the idiom for "render the file-routed child here." It bridges Solid Start's `RouteSectionProps.children` into OrderedRouter's slot.
- **`disabled`** — skip this route entirely (next/prev skip it).
- **`detached`** — render but exclude from the ordered traversal (used for screens reachable from the flow but not part of the sequence).
- **Layouts** — `<Route component={Layout}>` with children `<Route>`s becomes a wrapping layout. `PagesLayout` (and `FlowLayout`) are provided from `@repo/ui/navigation/OrderedRouter/layouts/`.

## Inside a step page

```tsx
import { useOrderedRouter } from "@repo/ui/navigation/OrderedRouter";

export default function IntroPage() {
  const orderedRouter = useOrderedRouter();

  return (
    <PageLayout title={t`Welcome`}>
      {/* content */}
      <Button
        variant="primary-hard"
        size="full-width"
        onClick={() => {
          orderedRouter.pageController.next();
        }}
      >
        <Trans>Continue</Trans>
      </Button>
    </PageLayout>
  );
}
```

`useOrderedRouter()` returns:

- `pageController` — the page controller (see below) controlling next/prev/goto.
- `route()` — accessor for the current route's `path`.
- `baseUrl()` — the OrderedRouter's base URL.
- `push(path)` / `replace(path)` — flow-local navigation.
- `complete()` — trigger `onComplete` (manually advance past the last step).
- `direction()` — `+1` going forward, `-1` going back (for animations).

`useOrderedRouter.layout()` — used inside layout components (`PagesLayout` etc.) to read the route list, current index, etc.

## Page controller

`pageController` (from `createPageController`, see `packages/ui/src/pages/createPageController.tsx`) is the imperative interface for moving through the flow:

```ts
orderedRouter.pageController.next();
orderedRouter.pageController.next({ params: { tierOrProductId: "basic" } });
orderedRouter.pageController.prev();
orderedRouter.pageController.goto(2);                  // index
orderedRouter.pageController.goto("/select-plan");     // route path (TODO in current impl — may throw)
orderedRouter.pageController.next.after("/intro");     // advance to the step *after* the one matching this index/route
orderedRouter.pageController.prev.before("/confirm");  // go to step before this index/route
orderedRouter.pageController.isFirst();                // bool
orderedRouter.pageController.isLast();                 // bool
orderedRouter.pageController.current();                // accessor → current index
orderedRouter.pageController.count();                  // accessor → total step count (or null)
orderedRouter.pageController.events?.on("change", ({ index }) => { ... });
```

Pass `context` to `next()`/`goto()` to thread per-transition data (`{ params: {...} }`) that downstream layouts (`FlowLayout`) consume to update the URL.

## Path params

If a route's `path` contains `:param` segments (`/:tierOrProductId/repayment`), `next()` / `goto()` must supply matching `context.params`:

```tsx
<Route path="/:tier/repayment" component={() => children} />;

// elsewhere:
orderedRouter.pageController.next({ params: { tier: "premium" } });
```

A `path` whose dynamic segment can resolve to a fixed value at render time often hard-codes it instead — see the real example where `path={\`/\${(subscriptions.active() && tier) || ":tierOrProductId"}/repayment\`}`.

## Carry flow state in the URL, not in shared signals

A multi-step flow is the prime case of the general rule to **carry view-determining state in the URL** (see `routes-and-overlays` for the principle and its testability/deep-link benefits). When a step makes a selection that **later steps depend on** — a chosen plan, a product id, a mode — store it in the URL as a route param instead of a signal/store threaded across the flow: the selecting step writes it by advancing with `params`, downstream steps read it with `useParams`.

```tsx
// Selecting step — the choice goes into the URL as it advances
orderedRouter.pageController.next({
  params: { tierOrProductId: selectedTier() },
});

// Downstream step — reads the dependency back out of the URL
const params = useParams<{ tierOrProductId: string }>();
const tier = () => Subscription.Tier.defaulted(params.tierOrProductId);
const product = () => shopping.product(params.tierOrProductId as Product.Id);
```

The param _is_ the dependency the downstream step needs — no prop-drilling, no cross-step mutable state. The canonical example is the `credit-account/start` flow (`tierOrProductId`). The payoff specific to flows: each step is reachable and testable at its own URL without replaying the steps that precede it.

## Layouts

- **`PagesLayout`** (`@repo/ui/navigation/OrderedRouter/layouts/PagesLayout`) — the standard layout: progress indicator + child page. Wrap step routes in this when you want the progress UX.
- **`FlowLayout`** (`@repo/ui/navigation/OrderedRouter/layouts/FlowLayout`) — richer layout with transition animations and configurable header/footer slots.

You can also write a custom layout: any component whose `Route` has children acts as a layout, and inside it call `useOrderedRouter.layout()` to access the routes list and current index.

## File layout

The convention is:

```
routes/(...)/start.tsx               # the parent: defines <OrderedRouter>
routes/(...)/start/intro.tsx         # a step page
routes/(...)/start/details.tsx       # a step page
routes/(...)/start/select-plan.tsx   # a step page
```

The parent file sets up `<OrderedRouter>` with `component={() => children}` slots; the step pages are normal Solid Start route files matching the same URL paths.

## Don't

- Don't navigate between flow steps with `AppRouter.push(...)` directly — use `pageController.next()` so progress/transitions stay in sync.
- Don't render step pages outside their parent `<OrderedRouter>` — they'll throw `"useOrderedRouter called outside of OrderedRouter."`.
- Don't make a `<Route>` component that does its own routing — wrap with `<Show>`/`<Switch>` at the OrderedRouter level so disabled/branches reflect in the ordered list.
- Don't put a feature-store-level mutation inside a `Route`'s `component` prop — components must be pure render functions; do mutations in event handlers (e.g. `onClick`).
- Don't reuse `pageController` across separate flows — each `OrderedRouter` has its own.
- Don't hold a cross-step selection (plan, product id, mode) in a shared signal/store — carry it in the URL via route params and read it with `useParams`.
