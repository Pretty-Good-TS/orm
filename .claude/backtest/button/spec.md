# Spec: Button — primitive button component

## Target paths

This is a multi-file implementation. Both files together form the unit:

- `/Users/patrickw/Projects/Kikoff/js-monorepo/packages/ui/src/buttons/Button.tsx` — the component.
- `/Users/patrickw/Projects/Kikoff/js-monorepo/packages/ui/src/buttons/Button.module.scss` — the styles (or whichever filename the implementation conventions choose for component-scoped styles next to the component).

`Button` is the canonical primitive button in `@repo/ui`. It is the most commonly-used component in the codebase — almost every action in the app uses it, directly or via composition (e.g. `LoadableButton as={Button}`).

## Public API

Default export only: `Button`.

It wraps a native `<button>` element and accepts everything `<button>` accepts (event handlers, `disabled`, `type`, `aria-*`, etc.) plus the props below.

| Prop        | Type                          | Required | Notes                                                              |
| ----------- | ----------------------------- | -------- | ------------------------------------------------------------------ |
| `variant`   | union of variant strings (see below) | yes | Visual variant.                                              |
| `size`      | union of size strings (see below)    | yes | Dimensional variant.                                         |
| `floating`  | `boolean`                     | no       | Default `false`. Visible only on certain variants (see Visuals).   |
| `class`     | `string`                      | no       | Merged with the component's own classes.                           |
| `children`  | `JSX.Element`                 | yes      | The button label content.                                          |
| `...rest`   | `ComponentProps<"button">`    | —        | All other native `<button>` attributes pass through.               |

The button's `type` attribute defaults to `"button"` (not `"submit"`). Callers can override via the passed-through attributes.

## Variants

`variant` is one of:

- `"primary-hard"`
- `"primary-soft"`
- `"secondary"`
- `"destructive"`
- `"destructive-dugout"`
- `"text"`
- `"text-primary"`
- `"outlined"`
- `"dugout"`

## Sizes

`size` is one of:

- `"small"`
- `"standard"`
- `"large"`
- `"full-width"`

## Visuals

A reset baseline applies to all buttons:

- No native border or background.
- `cursor: pointer`.
- Inherits font from the parent.
- Removes the focus outline (the project's overall focus system handles this elsewhere).
- Smooth transition (~0.2s) on visual property changes.
- Single-line text (no wrapping).
- Disabled state: 70% opacity in addition to per-variant disabled styling below.

### Per-variant appearance

| Variant              | Background        | Text color              | Other                                                                                   |
| -------------------- | ----------------- | ----------------------- | --------------------------------------------------------------------------------------- |
| `primary-hard`       | `--inverse`       | `--strong-on-inverse`   | When disabled: bg `--weak-on-dugout`, text `--on-primary`. Hover (pointer): scale 1.015. |
| `primary-soft`       | `--inverse`       | `--strong-on-inverse`   | Same disabled + hover behavior as primary-hard.                                          |
| `secondary`          | `--container`     | `--strong`              | Text is underlined. If `floating`, drop a soft outer shadow (`1px 2px 4px 1px --outline`). |
| `destructive`        | `--container`     | `--error`               | Text is underlined.                                                                      |
| `destructive-dugout` | `--dugout`        | `--error`               | —                                                                                        |
| `text`               | `--container`     | `--strong`              | —                                                                                        |
| `text-primary`       | `--container`     | `--primary`             | —                                                                                        |
| `outlined`           | (none)            | `--strong`              | 1px inset border via `inset 0 0 0 1px --strong` shadow.                                  |
| `dugout`             | `--dugout`        | `--strong-on-dugout`    | —                                                                                        |

(Note: `primary-hard` and `primary-soft` currently render identically; the distinction is reserved for future visual variants.)

### Per-size dimensions

| Size           | Height | Horizontal padding | Border radius | Width                              |
| -------------- | ------ | ------------------ | ------------- | ---------------------------------- |
| `small`        | 32px   | 12px               | 24px          | content-driven (inline-block)      |
| `standard`     | 48px   | 24px               | 32px          | content-driven                     |
| `large`        | 48px   | 24px               | 32px          | 100% (capped at 400px max-width)   |
| `full-width`   | 48px   | 24px               | 32px          | 100% (no cap)                      |

### `floating` flag

Adds a soft drop shadow. In the current visual system it only takes effect on the `secondary` variant (above). It's an *additive* prop, orthogonal to `variant` and `size`.

## Behavior

- The component is a thin wrapper around `<button>` — no internal state, no effects, no async behavior.
- Pass-through: every native attribute supplied by the caller reaches the underlying `<button>`. `class` is composed with the component's own classes (caller's classes appended).
- The `type="button"` default is set so the button doesn't accidentally submit forms; this can be overridden by the caller.

## What the implementation should NOT do

- Don't render the children inside any wrapper (e.g. no `<span>` around `children`).
- Don't bake icon support into the component — icons are placed in `children` by the caller.
- Don't ship with a `defaultProps` or React-style polyfill.

## Constraints

- Implementation language: Solid (the file is `.tsx`, the styles are a SCSS module in this codebase).
- The component is consumed by both apps and other UI primitives (especially `LoadableButton` via `as={Button}`).
