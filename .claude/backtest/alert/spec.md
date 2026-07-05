# Spec: Alert — inline messaging primitive

## Target path

`/Users/patrickw/Projects/Kikoff/js-monorepo/packages/ui/src/info/Alert.tsx`

Single-file. `Alert` has no SCSS module — its styling is composed entirely from utility classes and from the container primitive it builds on.

`Alert` is the canonical primitive for showing an inline message: validation errors, important notices, promotional callouts. It always has an icon and a body, and it visually communicates a "type" (the message's severity / kind).

## Use cases

```
[!]  Something went wrong. Please try again.            (error)
[i]  This account has multiple unpaid invoices.         (info)
[⚠]  Your payment is due in 3 days.                     (warning)
[%]  Limited-time offer: 20% off your next payment.     (discount)
```

A typical row: icon on the left, message text on the right. The icon visually identifies the message kind; the body holds the message.

## Public surface

The component is the default export. Design the rest of the public API based on the project's component conventions and the use cases below.

### Required behavior

- **Type prop** — the message kind. Four choices: `"error"`, `"warning"`, `"info"`, `"discount"`. Drives the default icon and the default color.
- **Variant prop** — two visual treatments:
  - One that draws a colored border around the alert ("outlined" treatment).
  - One that uses a tinted background in the type's color family ("color-on-dugout" treatment — type-color text on a dugout-tinted-by-type background).
  - The default if the caller doesn't pass one is the bordered treatment.
- **Children** — the message body, rendered to the right of the icon, expanding to fill remaining horizontal space.
- **Icon** — defaults from the type (see below), but overridable via a prop. The default icon for each type:
  - `error` → the Error icon
  - `warning` → the Warning icon
  - `info` → the Info icon
  - `discount` → the Price-Tag icon
- **Per-region customization for the icon** — the caller should be able to attach props (class, attributes) to *just* the icon region. Use the codebase's standard mechanism for per-region prop forwarding (see the `solid-components` skill).

### Composition

The alert is built on top of the project's bordered/raised container primitive — the one used for cards, content panels, and similar wrappers. Inherit the container's prop surface (so any prop the container takes also works on the Alert), and use the container's own outline/styling APIs rather than re-implementing borders manually.

### Color semantics

The "type color" is the CSS variable named after the type (e.g. `--error`, `--warning`, `--discount`). The exception is `info`: because the info color isn't intended for text rendering, use `--strong` for both the icon color and the bordered-variant outline in that case.

## Visuals

- The alert is a horizontal flex row: icon region, then body region.
- Icon region: small right margin (~12px). Icon takes the type color (per the rule above).
- Body region: expands (`flex: 1` style behavior) to fill the remaining horizontal space.

### "Outlined" treatment

- A 1px outline / border in the type color (or `--strong` for `info`).
- No background tint — uses the container's default background.

### "color-on-dugout" treatment

- A tinted background using the type's dugout variant (e.g. `--error-dugout`, `--warning-dugout`, `--discount-dugout`; for `info`, `--strong-dugout`).
- Text and icon color: the type color (or `--strong` for `info`).
- No outline.

## Constraints

- Solid component (`.tsx`).
- No SCSS module — use only utility classes and the container primitive's APIs.
- Icons in source must be written as escape sequences, not literal characters (see the `icons` skill for the rules on PUA codepoints).
- Use semantic color tokens; never hex codes.
- The icon-region wrapper should be a `<div>` (not a `<span>` or `<header>` — it's a region, not a heading).
- The default icon for each type should be exposed as a static on the component itself, so callers can reference the mapping if they need to.
