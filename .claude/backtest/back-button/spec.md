# Spec: BackButton — back navigation primitive

## Target path

`/Users/patrickw/Projects/Kikoff/js-monorepo/packages/ui/src/navigation/BackButton.tsx`

A small, icon-only button used at the top of pages and overlays to navigate back. It's used throughout the app — wherever a page-level back affordance is wanted. The icon is a left-pointing arrow.

## Public surface

### `<BackButton>`

The default export. Renders a clickable element containing the back-arrow icon at a medium size and natural (content-driven) width.

The component **composes the project's `ContainerButton`** primitive (from `../buttons/ContainerButton`), which is a generic clickable-container component that takes the same prop shape as a `<div>` plus a few extras (`disabled`, `as`, `onClick`, etc.). `BackButton` accepts and forwards all the props `ContainerButton` accepts; the only thing it adds visually is the icon and a couple of default classes.

Design the prop type to express "everything ContainerButton accepts, plus the option to provide a `class` to merge with the component's own classes."

### `BackButton.WithContent`

A paired companion that renders a row with the `BackButton` on the left and custom content (a title, breadcrumbs, or arbitrary children) on the right. Use when the back affordance should sit inline with header content.

Props:

- `onBack` — required callback fired when the back button is clicked. Beyond just navigation, callers sometimes want side effects (analytics, confirmation prompts, etc.), so this is a generic callback.
- `propsFor` (optional) — escape hatch for customizing the inner `BackButton`. The caller can pass `propsFor.button` with any subset of `BackButton`'s props (including `onClick` for additional behavior on top of `onBack`).
- `children` — required. The content that sits to the right of the back button.
- Plus the usual native `<div>` attributes pass through to the outer wrapper.

The row layout: back button on the left, small gap (~8px), content on the right. Use the project's layout-utility class for a centered flex row.

When `propsFor.button.onClick` is supplied, both `onBack` *and* the supplied `onClick` should fire on click — the consumer's `onClick` extends rather than replaces `onBack`. The project has a helper for composing/coalescing handlers (event-handler-union resolution); use it rather than writing a manual `(e) => { a(); b(); }` chain.

## Visuals

`BackButton`:

- Renders the back-arrow icon at the project's medium icon size. Use the project's icon system (the icon font + the `icon:<size>` utility class — see the `icons` skill), not an SVG component.
- Width is content-driven (use the layout utility for `fit-content`).
- All other styling is inherited from `ContainerButton`'s defaults.

`BackButton.WithContent`:

- Outer wrapper is a flex row, items vertically centered.
- Back button sits flush left with ~8px right margin separating it from the content.
- Content wraps in an inner `<div>`.

## Constraints

- Solid component (`.tsx`).
- No SCSS module (no per-component module needed — the styling fits in utility classes + `ContainerButton`'s own module).
- The back-arrow icon belongs to the `KikoffIcons` font. See the `icons` skill for the codepoint and the escape-sequence rule.
- The `BackButton.WithContent` arrow form (`Foo.Bar = (...) => ...`) is the standard for paired sub-components in this codebase.

## Imports likely needed

(The skills document the patterns; these names are mentioned so you know what's available.)

- `ContainerButton` from `../buttons/ContainerButton`.
- `c` from `class-c` for class composition.
- A handler-union helper for combining `onBack` and `propsFor.button.onClick` (project utility).
- `PropsFor.createHandler` for the `propsFor` escape hatch on `WithContent`.
