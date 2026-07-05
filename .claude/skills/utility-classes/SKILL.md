---
name: utility-classes
description: The global utility class system — text:, color:, icon:, p-/m-, row/column/expand, etc. These are how components are styled inline without writing CSS. Use whenever you write JSX class strings.
---

# Utility classes

The repo has a Tailwind-style global utility class system, defined in SCSS at `packages/ui/src/global/`. Apps import `@repo/ui/global/all.scss` at boot, which makes these classes available everywhere. Components reach for these _before_ writing module CSS.

All utility classes are scoped under `#global-root` (the app's root container is set up to be `#global-root`).

## Typography — `text:<size>` and `+`/`++`

Sizes (font-size, line-height, font-weight together):

| Class            | Use for                                      |
| ---------------- | -------------------------------------------- |
| `text:heading-1` | Massive titles (64px)                        |
| `text:heading-2` | Large titles (48px)                          |
| `text:heading-3` | Section titles (30px)                        |
| `text:heading-4` | Card/panel titles (24px)                     |
| `text:large`     | 19px body                                    |
| `text:regular`   | 16px body (the default — body inherits this) |
| `text:small`     | 14px body                                    |
| `text:mini`      | 12px body                                    |
| `text:micro`     | 9px uppercase (eyebrows, badges)             |

Weight modifiers (append):

- `text:regular+` — adds `font-weight: 600` (semi-bold).
- `text:regular++` — adds `font-weight: 700` (bold).
- Bare `text:+` / `text:++` — apply the weight without changing size (so a parent's size cascades).

Note `h1`/`h2`/`h3`/`h4` already extend `text:heading-N` — don't double-apply.

```tsx
<div class="text:heading-3 mb-2">Title</div>
<p class="text:regular color:moderate">Body</p>
<span class="text:mini color:subtle">Caption</span>
```

## Colors — `color:<token>`

Color tokens come from the semantic palette (`packages/ui/src/global/colors/themes/light.scss`). Common ones:

| Token                                             | Meaning                                      |
| ------------------------------------------------- | -------------------------------------------- |
| `color:strong`                                    | Highest-contrast text (titles, primary text) |
| `color:moderate`                                  | Body text                                    |
| `color:moderate-weak`                             | De-emphasized text                           |
| `color:weak`                                      | Lowest-contrast text                         |
| `color:strong-on-inverse`                         | White-equivalent on dark surfaces            |
| `color:moderate-on-dugout`                        | Body text on a sunken surface                |
| `color:primary`                                   | Primary accent (green)                       |
| `color:on-primary`                                | Foreground on primary                        |
| `color:success` / `color:warning` / `color:error` | Semantic state colors                        |

Backgrounds use the same tokens with a `bg:` prefix in the same class space (e.g. `bg:dugout`, `bg:inverse`). Outlines: `outline:<token>` / SCSS uses `border: 1px solid var(--outline)` etc.

Inside SCSS, reference the same tokens as CSS custom properties: `color: var(--strong); background: var(--container);`.

**Don't write hex codes in components.** If you genuinely need a one-off color, accept it as a prop or add a new semantic token.

## Spacing — `p-`, `m-`, `gap-`

Padding/margin on the 8-point grid (multiples of 0.5rem = 8px). Sizes: `0, 0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10` (numbers multiply by 8px — so `p-2` is 16px, `mb-1.5` is 12px).

| Pattern                                    | Effect                        |
| ------------------------------------------ | ----------------------------- |
| `p-<n>`                                    | padding all sides             |
| `px-<n>`                                   | padding-inline (left + right) |
| `py-<n>`                                   | padding-block (top + bottom)  |
| `pt-<n>`, `pr-<n>`, `pb-<n>`, `pl-<n>`     | per-side padding              |
| `m-<n>`, `mx-<n>`, `my-<n>`, `mt-<n>`, ... | margins similarly             |
| `gap-<n>`                                  | flex/grid gap                 |

Stylelint enforces the 8-point grid for raw pixel values (allowlist: `-1px`, `1px`, `2px`, `6px`) — round to multiples of 4 in SCSS, or use these utility classes in JSX.

## Layout — flex containers

| Class                          | Effect                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `row`                          | `display: flex`                                                               |
| `row-center`                   | `display: flex; align-items: center;`                                         |
| `column`                       | `display: flex; flex-direction: column`                                       |
| `column-center`                | `display: flex; flex-direction: column; align-items: center;`                 |
| `column-start`                 | `display: flex; flex-direction: column; align-items: flex-start;`             |
| `justify-center`               | `justify-content: center`                                                     |
| `justify-between`              | `justify-content: space-between`                                              |
| `center-child`                 | `display: flex; align-items: center; justify-content: center;`                |
| `expand`                       | `flex: 1; min-width: 0; min-height: 0;` (the standard "fill remaining space") |
| `flex-1` / `flex-2` / `flex-3` | flex grow weights                                                             |
| `inline-flex`                  | `display: inline-flex`                                                        |

Sizing helpers:

| Class                                          | Effect                  |
| ---------------------------------------------- | ----------------------- |
| `h-full`                                       | `height: 100%`          |
| `w-full`                                       | `width: 100%`           |
| `w-fit` / `fit-content`                        | `width: fit-content`    |
| `block` / `inline-block` / `inline` / `hidden` | display utilities       |
| `relative` / `absolute` / `fixed`              | position utilities      |
| `overflow-hidden` / `no-collapse`              | overflow utilities      |
| `rounded-full`                                 | full-radius circle/pill |
| `z-1`                                          | `z-index: 1`            |

## Icons — `icon:<size>`

`icon:xsmall` (12px), `icon:small` (18px), `icon:medium` (24px), `icon:large` (40px), `icon:x-large` (48px). See `icons` skill.

## Transitions — `transition-<label>`

Tokens map to `--<label>-s` CSS variables and `.transition-<label>` classes (`transition-normal`, etc.). For inline styles, prefer `transition: var(--normal-s)`.

## Composing

These classes are designed to be combined inline:

```tsx
<div class="row-center justify-between p-3 bg:dugout">
  <span class="text:regular+ color:strong">Label</span>
  <span class="text:small color:moderate">value</span>
</div>

<div class="column center-child h-full">
  <div class="text:heading-3 mb-2">Title</div>
  <p class="text:regular color:moderate mb-4">Body</p>
  <Button variant="primary-hard" size="large">Continue</Button>
</div>
```

Compose with `class-c` when class names are dynamic or come from props:

```tsx
import c from "class-c";

<div class={c`row-center px-2 ${className} ${{ active: isActive() }}`} />;
```

## When to use a module class instead

These utilities cover the **80% inline layout** case. Reach for `.module.scss` when:

- You need pseudo-elements (`::before`, `:focus-within`, hover state with non-trivial styling).
- A class name encodes a _component-level identity_ (`.button`, `.variant:primary-hard`) — those still go in the component's module.
- You're authoring a primitive (`Card`, `Button`, `Detail`) that defines its own variants.

If you find yourself writing `.foo { display: flex; align-items: center; padding: 16px; }` in a module, replace the module class with `class="row-center p-2"` inline.

## Strict rules

- **Always use the semantic color tokens.** Never hardcode hex codes, raw `rgb(...)`, or named CSS colors in components. If the design calls for a color, it has a token.
- **Always use the typography variants** (`text:heading-1` ... `text:micro`, with `+`/`++` weight modifiers). Never set `font-size` or `font-weight` directly in JSX or in a module rule.
- **Always use the spacing scale** (`p-<n>`, `m-<n>`, `gap-<n>`, multiples of 8px). Raw `padding: 5px` in a module is a stylelint violation.
- **Always use the transition tokens** (`var(--normal-s)` etc., or `transition-<label>` classes). Raw `transition: 0.2s` is wrong.

If something appears genuinely missing from the global system, extend it (see `styling` for source-file locations) — don't introduce a one-off local token.

## Don't

- Don't reach for module CSS when a utility class would do.
- Don't write inline `style={{ padding: "16px" }}` for static values — `class="p-2"` is the convention.
- Don't combine a typography utility with an inline `font-size`/`font-weight` — they fight.
- Don't write your own padding scale, color tokens, or transition durations. Add to the global system if something is genuinely missing, but only after confirming nothing existing fits.
- Don't apply `text:+` / `text:++` on a parent and then re-apply a `text:<size>` on a child expecting weight to cascade — `text:<size>` resets weight to the size's default. Use the combined `text:<size>+` form on the child.
