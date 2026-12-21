---
name: styling
description: How styling is done in this repo — SCSS modules, the class-c helper, CSS custom properties, stylelint rules. Use when adding styles, classes, or theme tokens.
---

# Styling

## Stack

- **Global utility classes** for layout and theming — `text:`, `color:`, `p-`, `row`, etc. See `utility-classes`.
- **SCSS modules** (`*.module.scss`) co-located next to each component for everything utilities can't express.
- **`class-c`** for composing class names (imported as `c`).
- **CSS custom properties** for theme tokens (colors, transitions, sizes).
- **Stylelint** with the SCSS, css-modules, idiomatic-order, and 8-point-grid configs.

No Tailwind. No CSS-in-JS. No global stylesheets per component.

Reach for utility classes **first** — `class="row-center p-2 text:regular color:moderate"`. Module CSS is for pseudo-elements, animations, and component-identity classes (`.button`, `.variant:primary`). See `utility-classes` for the full token list.

## SCSS modules

Each component owns one module file with the same basename:

```
Button.tsx
Button.module.scss
```

Class names in the module are **kebab-case**, including "namespaced" classes that use the SCSS escape syntax for `:` (e.g. `variant\:primary-soft`, `size\:small`). Reference them in TSX with the bracket-quoted form when the name contains characters that aren't valid JS identifiers:

```tsx
import styles from "./Button.module.scss";

<div class={styles.button} />
<div class={styles["variant:primary-soft"]} />
```

The TypeScript `typescript-plugin-css-modules` plugin (configured in `solid-library.json`) generates types for these — VS Code will autocomplete class names from the module.

### Prefix grouping

When several classes share a prefix (variant, size, status, type, kind, etc.), **group them under one parent rule** rather than writing each at the top level. Use the `&.<prefix>\:` nested selector to share the prefix.

```scss
// Good — prefixes grouped, less repetition, visually cohesive
.button {
  // base styles
  border: none;
  cursor: pointer;
  transition: var(--normal-s);

  &.variant\: {
    &primary-soft,
    &primary-hard {
      background: var(--inverse);
      color: var(--strong-on-inverse);
    }
    &secondary {
      color: var(--strong);
    }
    &outlined {
      box-shadow: inset 0 0 0 1px var(--strong);
    }
  }

  &.size\: {
    &small {
      height: 32px;
    }
    &large,
    &standard {
      height: 48px;
    }
  }
}

// Avoid — each variant a top-level rule, prefix repeated, no nesting
.button {
  /* base styles */
}
.variant\:primary-soft,
.variant\:primary-hard {
  /* ... */
}
.variant\:secondary {
  /* ... */
}
.variant\:outlined {
  /* ... */
}
.size\:small {
  /* ... */
}
.size\:large,
.size\:standard {
  /* ... */
}
```

The grouped form pairs with the `c(styles)\`variant:${variant} size:${size}\``pattern in the JSX (see`class-c` below): the JSX composes the namespaced class names by interpolation, and the SCSS composes them by nesting, so the two sides mirror each other.

## class-c

`c` (from the `class-c` package) is the standard way to build a `class` string. Three call shapes:

```tsx
import c from "class-c";
import styles from "./Foo.module.scss";

// Tagged-template form for inline kebab-case classes
class={c`row-center px-2 ${className} ${{ active: isActive() }}`}

// Module-scoped form — every class in this template is resolved through `styles`
class={c(styles)`button variant:${variant()} size:${size()}`}

// Chain with `.c` to start a new scope — used for unscoped utility classes and forwarded `className`
class={c(styles)`button variant:${variant} size:${size} ${{ floating }}`.c`
  ${size === "small" && "text:small"}
  text:+
  ${className}
`}
```

### Scoping rules (critical)

`c(styles)\`...\``creates a **scoped context**: **everything inside the template literal — bare names, interpolated values, prefixed/suffixed compositions, even falsy values from object shorthands — is looked up in`styles`.** Classes not found in the styles object are **silently dropped\*\*. This is essential to internalize:

```tsx
// Wrong — className is forwarded by the caller, NOT in styles, so it disappears
class={c(styles)`button variant:${variant} ${className}`}

// Right — chain `.c` to reset to an unscoped context for the forwarded class
class={c(styles)`button variant:${variant}`.c`${className}`}

// Right — global utility classes (text:+, row, p-2, etc.) are NOT in the styles module,
// so they also need their own unscoped chain
class={c(styles)`button size:${size}`.c`text:+ ${className}`}
```

Chains can extend as many times as needed: `c(styles)\`a b\`.c\`c d\`.c(otherStyles)\`e f\``. Each `.c`opens a new context.`c(styles)\`a b\`.c(forwardedString)` is a clean shorthand for "module classes plus a forwarded string."

### Conventions

- Booleans / object maps add or omit classes (`${{ floating }}` toggles `floating` — looked up in the current scope's styles if scoped).
- Falsy interpolations are dropped (`${cond && "foo"}` is safe).
- Forwarded `className` lives in the **last `.c` chain** so callers can extend with both unscoped global utilities and their own classes.
- A bare-name class in the scoped form (`button`) and a prefix-template class (`variant:${variant}`) are both resolved through `styles` — make sure every class you want module-scoped exists in the `.module.scss` file, and every class you want global lives in a `.c` chain after.

## CSS custom properties — strict rule

**Always use semantic tokens. Never hard-code colors, transition durations, or design-system values.** Hex codes, raw `rgb(...)`/`hsl(...)`, raw `0.2s` transition values, and per-component fudged dimensions for design-system aspects are all violations.

```scss
// Good
.bar {
  background: var(--inverse);
  color: var(--strong);
  transition: var(--normal-s);
}

// Avoid
.bar {
  background: #131413; // use var(--inverse)
  color: #333433; // use var(--strong)
  transition: 0.2s; // use var(--normal-s)
}
```

The only acceptable inline literals are:

- Layout/spacing values that aren't part of the design system (e.g. component-specific padding when not an 8-point multiple, and only with a stylelint allowlist entry).
- Values that are genuinely one-off and not on the token list — in which case a brief comment explaining why is required.

If a token you need doesn't exist, add it to the global stylesheet that owns the token (see below) — don't invent a local one.

### Where the tokens live

Source files for the design-system tokens. The canonical names are listed below and in `utility-classes`, so you rarely need to open these — reach for them when you need a token that isn't listed:

| Token category         | Source                                                                                                | CSS-var prefix(es)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Semantic colors        | `packages/ui/src/global/colors/themes/light.scss`                                                     | `--strong`, `--moderate`, `--moderate-weak`, `--weak`, `--container`, `--dugout`, `--inverse`, `--outline`, `--outline-strong`, `--primary`, `--primary-strong`, `--primary-weak`, `--primary-dugout`, `--accent`, `--strong-on-inverse`, `--moderate-on-inverse`, `--weak-on-inverse`, `--strong-on-dugout`, `--moderate-on-dugout`, `--weak-on-dugout`, `--on-primary`, `--on-primary-strong`, `--on-primary-weak`, `--on-primary-dugout`, `--error`, `--warning`, `--success`, `--discount`, ... |
| Raw hues               | `packages/ui/src/global/colors/hues.scss`                                                             | `--black-50` ... `--black-900`, `--green-50` ... `--green-900`, plus `forest`/`yellow`/`red`/`blue`/`purple` palettes and gradient tokens. Reach for a raw hue only when no semantic token fits.                                                                                                                                                                                                                                                                                                    |
| Typography variants    | `packages/ui/src/global/typography/typography.scss`                                                   | Surfaced as utility classes `text:heading-1` ... `text:micro` (see `utility-classes`). The SCSS uses maps; don't reach for raw `font-size`/`font-weight` in a module.                                                                                                                                                                                                                                                                                                                               |
| Transition durations   | `packages/ui/src/animation/timings.module.scss`, re-exported as CSS variables in the animation global | `--fast-s`, `--normal-s`, `--slow-s`, etc.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Icon sizes             | `packages/ui/src/global/typography/icons/sizes.scss`                                                  | `--icon-xsmall`, `--icon-small`, `--icon-medium`, `--icon-large`, `--icon-x-large`. Use `icon:<size>` utility class instead in JSX.                                                                                                                                                                                                                                                                                                                                                                 |
| Layout utility classes | `packages/ui/src/global/utils/*.scss`                                                                 | `row`, `column`, `expand`, `p-<n>`, `m-<n>`, `gap-<n>`, etc. Don't replicate in a module.                                                                                                                                                                                                                                                                                                                                                                                                           |

In SCSS modules, reference tokens via `var(--<name>)`. In JSX, use the corresponding utility classes (`color:strong`, `bg:inverse`, `text:regular`, `icon:medium`) — see `utility-classes`.

For computed CSS variables driven by JS, use `Css.computedPxVariable.static(...)` from `@repo/utils-client/Css` rather than templating inline styles.

## Inline styles

Acceptable only for values that genuinely depend on runtime data (position, width percentages, dynamic colors):

```tsx
<div style={{ width: `${percent()}%`, "background-color": tier().color }} />
```

Static styling belongs in the module.

## SCSS variables

`$variables` are used for module-local constants (border radii, spacing scaffolds). Keep them at the top of the module:

```scss
$border-radius: 8px;
$meter-label-padding: 16px;

.track {
  border-radius: $border-radius;
}
```

If a value is shared across modules, promote it to a CSS variable in the global layer instead.

## Stylelint

`stylelint.config.mjs` enforces:

- **`stylelint-config-idiomatic-order`** — declarations follow the idiomatic CSS order (positioning → box → typography → visual). The autofixer will reorder for you.
- **`stylelint-config-css-modules`** — module-aware rules.
- **`stylelint-8-point-grid`** with base `4` and an allowlist of `-1px`, `1px`, `2px`, `6px`. Don't add `5px`, `7px`, `9px`, etc. as raw pixel values — round to a multiple of 4, or escape via the allowlist with a justification.
- **`scss/at-rule-no-unknown`** — `@use`, `@mixin`, etc. are fine; vendor-specific at-rules are not.

Run `pnpm stylelint:fix` to autofix.

## Don't

- Don't ship `.scss` (non-module) files alongside components — the global stylesheets are owned by `@repo/ui/global` and shouldn't grow per-component.
- Don't use `:global` to leak styles out of a module — if a class needs to be global, move it to the global stylesheet.
- Don't hard-code hex codes, raw rgb/hsl, or raw transition values in components. Use semantic tokens.
- Don't reach for raw `font-size` / `font-weight` in a module — use a `text:<variant>` utility class on the element, or extend the existing typography map at `packages/ui/src/global/typography/typography.scss` if a genuinely new variant is needed.
- Don't author component CSS in `style={...}` props except for runtime-computed values.
- Don't write `className` — the attribute is `class`.
- Don't put forwarded `className` inside a `c(styles)\`...\``scoped template. It always lives in a`.c\`...\`` chain.
