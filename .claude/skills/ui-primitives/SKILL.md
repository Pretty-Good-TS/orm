---
name: ui-primitives
description: Reference of the @repo/ui primitives — buttons, inputs, containers, layout, info components, animations, flow helpers. Use to find the right pre-built component before authoring a new one.
---

# UI primitives reference

Before writing a new visual primitive, check whether `@repo/ui` already has one. Import each component from its specific path; there's no barrel.

## Buttons (`@repo/ui/buttons/`)

| Component         | Use for                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `Button`          | Standard button. Required `variant` and `size` props.                                                                      |
| `LoadableButton`  | Async button. Renders spinner during pending, checkmark on success. Use `as={Button}` to compose with `Button`'s variants. |
| `ContainerButton` | An interactive container styled as a button (e.g. card-as-link).                                                           |

### Button

Variants: `primary-hard`, `primary-soft`, `secondary`, `destructive`, `destructive-dugout`, `text`, `text-primary`, `outlined`, `dugout`.
Sizes: `small`, `standard`, `large`, `full-width`.

```tsx
import Button from "@repo/ui/buttons/Button";

<Button variant="primary-hard" size="full-width" onClick={...}>
  <Trans>Continue</Trans>
</Button>
```

### LoadableButton

Compose with `Button` (or any `as`-target). Pass `text={{ pending, success }}` for state-specific copy. The `onClick` may be async — its promise drives the status transitions.

```tsx
import LoadableButton from "@repo/ui/buttons/LoadableButton";

<LoadableButton
  as={Button}
  variant="primary-hard"
  size="full-width"
  onClick={async () => {
    await doThing();
    LoadableButton.afterSuccess(() => {
      overlay.close(true);
    });
  }}
  text={{ pending: t`Saving...`, success: t`Saved` }}
>
  <Trans>Save</Trans>
</LoadableButton>;
```

`LoadableButton.afterSuccess(fn)` schedules `fn` to run after the success animation completes — use it for navigation/close after a successful action.

`LoadableButton.Status` is `"initial" | "pending" | "success"`. `<Form.Submit>` (see `forms`) plumbs this for you.

## Inputs (`@repo/ui/inputs/`)

| Component      | Notes                                                                                                                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TextInput`    | The standard text input. Accepts `register("field")` from `createForm`. Supports `leading`, `trailing`, `error`, `mask`, `format`. Has `TextInput.Action` for trailing buttons (eye toggle, etc.). |
| `Checkbox`     | Boolean.                                                                                                                                                                                           |
| `Radio`        | Single-choice from a group.                                                                                                                                                                        |
| `Select`       | Dropdown.                                                                                                                                                                                          |
| `Toggle`       | Switch.                                                                                                                                                                                            |
| `Autocomplete` | Combobox with options. Used with Google Maps Place picker.                                                                                                                                         |
| `ClickToCopy`  | Display value + copy-to-clipboard.                                                                                                                                                                 |
| `Form`         | `<form>` wrapper with submit-state context.                                                                                                                                                        |
| `Input`        | Lower-level primitive the others build on — don't use directly; reach for `TextInput`/`Checkbox`/etc.                                                                                              |

All form inputs are designed to consume the output of `createForm`'s `register(name)` (see `forms` skill).

## Containers (`@repo/ui/containers/`)

| Component          | Use for                                                                                                                            |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `Card`             | Bordered/raised content panel. Variants via `raised`, `dugout`, `outline`. Has `Card.Item` for tappable rows (extends `ListTile`). |
| `ScrollView`       | Scrolling container with edge fades.                                                                                               |
| `ScrollFade`       | Horizontal scroll with leading/trailing fade indicators.                                                                           |
| `ContinuousScroll` | Continuous (looping) scroll for ticker-style content.                                                                              |
| `ShowMore`         | Truncated content with a "show more" toggle.                                                                                       |

## Layout (`@repo/ui/layout/`)

| Component     | Use for                                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PageLayout`  | Standard page wrapper: title, optional back button, trailing slot, max-width-constrained content area. Has `PageLayout.PropsProvider` for cascading defaults. |
| `Constraints` | Max-width container. `Constraints.PropsProvider` cascades a `maxWidth`. `Constraints.Escape` opts a child out of the constraint.                              |
| `Section`     | Titled section with optional `propsFor.title`. Has `PropsProvider`.                                                                                           |
| `Masonry`     | Masonry grid layout.                                                                                                                                          |

Typical page shell:

```tsx
import PageLayout from "@repo/ui/layout/PageLayout";

<PageLayout title={t`Profile`} back>
  {/* page content */}
</PageLayout>;
```

## Info (`@repo/ui/info/`)

| Component       | Use for                                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `Alert`         | Inline messaging. Types: `error`, `warning`, `info`, `discount`. Variants: `outlined`, `color-on-dugout`.                          |
| `Banner`        | Full-bleed top/bottom banners (impersonation, cookie consent, ...).                                                                |
| `Chip`          | Small label/tag.                                                                                                                   |
| `Detail`        | Label/value pair. Has `Detail.PropsProvider` to set `variant` (`row`/`stacked`) for a group, and `Detail.Layout` for grid layouts. |
| `ListTile`      | Row with leading/label/title/subtitle/trailing slots.                                                                              |
| `StepCounter`   | "Step N of M" indicator.                                                                                                           |
| `Timeline`      | Vertical timeline. `Timeline.Event` is one row.                                                                                    |
| `UnitChange`    | Number with delta indicator (e.g. "+12 vs last month").                                                                            |
| `IconContainer` | Circle/square frame around an icon.                                                                                                |

## Navigation (`@repo/ui/navigation/`)

| Component                                      | Use for                                                                                                                                                                                                                                        |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Link`                                         | Standard link. Variants: `container`, `unstyled`. Routes via `@solidjs/router`'s `A`; falls back to `<a>` for external. Has `Link.Doc` for `<docs.pdf>`-style PDF links, `Link.External`, `Link.Phone`, `Link.Email`, `Link.If` (conditional). |
| `BackButton`                                   | Hardware-back-style icon button.                                                                                                                                                                                                               |
| `OrderedRouter` + `Route` + `useOrderedRouter` | Flow router for multi-step flows. See `ordered-router` skill.                                                                                                                                                                                  |

## Loaders (`@repo/ui/loaders/`)

| Component        | Notes                                              |
| ---------------- | -------------------------------------------------- |
| `Spinner`        | Inline spinner. Pass `color`, `size`, `center`.    |
| `Spinner.Common` | Centered standard spinner used in route fallbacks. |

## Animation (`@repo/ui/animation/`)

| Component          | Use for                                                |
| ------------------ | ------------------------------------------------------ |
| `Fade`             | Fade-in/out transition.                                |
| `Expand`           | Height-expand transition.                              |
| `TransitionHeight` | Animate child height changes.                          |
| `Delay`            | Delay a child by N ms.                                 |
| `Presence`         | Mount/unmount with transition.                         |
| `CheckAnimation`   | Animated checkmark (used by LoadableButton's success). |
| `Lottie` / `Rive`  | Animation runtimes.                                    |

## Flow (`@repo/ui/flow/`)

| Component           | Use for                                                                             |
| ------------------- | ----------------------------------------------------------------------------------- |
| `Async`             | Promise → JSX. `<Async fn={...} loading={...} error={...}>{(data) => ...}</Async>`. |
| `HydrationFallback` | Render `fallback` on server, `children` on client.                                  |
| `Identity`          | Render children with no wrapper. Useful as `as=` target.                            |
| `Switch`            | Wrapper around Solid's `<Switch>` with shorthand syntax.                            |
| `Wrap`              | Conditionally wrap children with a component.                                       |
| `WrapIf`            | Deprecated — use `Wrap`.                                                            |

Use `<Async>` any time a render depends on a one-off promise:

```tsx
import Async from "@repo/ui/flow/Async";

<Async fn={() => fetchPriceTable()} loading={<Spinner.Common />}>
  {(prices) => <PriceList prices={prices} />}
</Async>;
```

## Overlays (`@repo/ui/overlays/`)

| Component          | Use for                                                           |
| ------------------ | ----------------------------------------------------------------- |
| `ModalHeader`      | Title strip with a close button. Use at the top of every overlay. |
| `ModalSheetLayout` | The default overlay layout (`solid-overlays` `DefaultLayout`).    |
| `OverlayClose`     | Standalone close button (the `×` icon).                           |

## Errors (`@repo/ui/error/`)

| Symbol          | Use for                                                     |
| --------------- | ----------------------------------------------------------- |
| `ErrorProvider` | App-root wrapper that defines how errors flow to telemetry. |
| `useError()`    | Hook to capture errors from anywhere (`error.capture(e)`).  |

See `error-handling` skill.

## Datavis (`@repo/ui/datavis/`)

| Component                                           | Use for                                        |
| --------------------------------------------------- | ---------------------------------------------- |
| `Meter`                                             | Generic meter base.                            |
| `LinearMeter`                                       | Linear progress / segmented bar.               |
| Chart.js wrappers (via `chart.js`, `solid-chartjs`) | Charts — see `@repo/utils/UChart` for helpers. |

## Branding (`@repo/ui/branding/`)

| Component | Use for                                                                                    |
| --------- | ------------------------------------------------------------------------------------------ |
| `Logo`    | Brand logo. `Logo.Provider` cascades a `partner` so logos pick the right partner co-brand. |

## Decoration (`@repo/ui/decoration/`)

| Component | Use for           |
| --------- | ----------------- |
| `Line`    | Hairline divider. |

## Dashboard (`@repo/ui/dashboard/`)

| Component         | Use for                                           |
| ----------------- | ------------------------------------------------- |
| `DashboardLayout` | Bottom-nav-bar dashboard chrome for the main app. |

## External integrations (`@repo/ui/external/`)

| Component         | Use for                                                                               |
| ----------------- | ------------------------------------------------------------------------------------- |
| `GoogleMapsSolid` | Google Maps + Places autocomplete. Has `Map`, `Place.createAutocompleteController()`. |
| `Stripe`          | Stripe Elements wrapper. Has `Stripe.useContext()`.                                   |

## Decision: when do I write a new primitive?

- The behavior isn't in `@repo/ui` after a thorough check.
- It's reused across more than one app (otherwise put it in the app).
- It's a true visual primitive (button, input, container), not a feature-specific composition.

If you're composing existing primitives for a specific feature, write the composition in the app or `@app-modules/<name>/components/`, not in `@repo/ui`.

## Don't

- Don't write a one-off button styled with raw CSS — use `Button` with a variant.
- Don't roll your own modal/loader — use `solid-overlays` / `Spinner`.
- Don't add to `@repo/ui` for app-specific compositions — that bloats the shared library.
- Don't bypass `Link` with raw `<a>` tags for internal links — `Link` handles `@solidjs/router` integration, external detection, and analytics.
