# Spec: Detail — label / value primitive

## Target paths

Multi-file. Both files together form the unit:

- `/Users/patrickw/Projects/Kikoff/js-monorepo/packages/ui/src/info/Detail.tsx`
- `/Users/patrickw/Projects/Kikoff/js-monorepo/packages/ui/src/info/Detail.module.scss`

A small primitive in `@repo/ui` that displays a labeled piece of information — a "field" in a details panel, an account-info row, a payment summary line, anything where a short label sits next to (or above) a piece of content. The default export is the component `Detail`; design the rest of the public surface yourself based on the use cases below. Aim for an interface a competent reader of the codebase's component conventions would find idiomatic.

## Use cases

A real screen using `Detail` looks like one of these:

### 1. A few labeled fields in a row, label-beside-value

```
Name              Jane Doe
Email             jane@example.com
Date of birth     April 4, 1992
```

Each line is a `Detail`. Label and value are on the same row; the label is on the left, the value is on the right. Across the column, labels align left and values flow naturally.

### 2. A small stack of labeled fields, label-above-value

```
Name
Jane Doe

Email
jane@example.com

Date of birth
April 4, 1992
```

Label sits above the value. Labels are visually de-emphasized (smaller, lighter color).

### 3. A grid of label-above-value fields

```
Name            Email             DOB
Jane Doe        jane@example.com  April 4, 1992

Phone           Address           ...
(415) 555-...   ...
```

Multiple Details wrap onto rows, each Detail occupying an equal share. This needs to compose with the stacked layout above (label on top, value below), and the grid container handles spacing between Details (so Details inside a grid don't keep their normal vertical margin).

### 4. Cascading the layout choice across a group

A page or section often has many Details that all share the same layout (all row, or all stacked). Repeating the layout prop on every Detail is annoying — there should be a way to set it once for a group of children and let them inherit it. Don't make a separate `DetailRow` and `DetailStacked` — keep one component and use the codebase's standard mechanism for cascading defaults to descendants.

### 5. Customizing a single region of a Detail at the call site

Occasionally a caller needs to attach a custom class or attribute to *just* the label or *just* the value of one Detail (e.g. give the label a smaller font, or add an `aria-label` to the value). The component should expose a way to do this without callers needing to wrap the whole thing themselves. Use the codebase's standard mechanism for per-region prop forwarding.

### 6. Missing layout choice is a programming error

If a `Detail` is rendered without a layout choice (neither directly nor via the group default), throw a clear error at render time. It's better to fail loudly than to silently render in some default state.

## Visual specifics

These constrain the styling layer; everything else is design freedom.

### Row layout (label-beside-value)

- Layout: horizontal flex row, items vertically centered.
- Label color: `--moderate`. Value color: default (`--strong`).
- The label region should flex to take available room; the value sits to its right at its natural width.
- Per-Detail vertical margin: 16px top and bottom (so a stack of Row Details has breathing room without callers having to add it).

### Stacked layout (label-above-value)

- Layout: block (label above, value below).
- Label uses the small typography variant (use the project's typography utility, not raw `font-size`).
- Label color: `--moderate-weak`. Value color: default (`--strong`).
- Label sits ~4px above the value.
- Per-Detail vertical margin: 16px top and bottom.

### Grid layout (containing stacked Details)

- Container: flex row that wraps to multiple lines, with 16px gap between items.
- Each direct child Detail gets equal width (`flex: 1`).
- Detail's own per-Detail vertical margin is reset to 0 inside the grid (the grid's gap is doing the spacing).
- Each contained Detail uses the stacked variant (it's a grid OF stacked Details — that's how the grid pairs with the inner-Detail layout).

## Constraints

- Solid component (`.tsx`).
- The wrapper element type for the label region should be semantic — a label is a heading-like region within the Detail.
- No internal state, no effects.
- Don't use raw `font-size` / `font-weight` in the SCSS module — use the project's typography variants via JSX classes.
- Use semantic color tokens (`var(--moderate)`, `var(--moderate-weak)`, etc.); never hex codes.
- File and namespace naming: the file is `Detail.tsx`, the namespace and default export are both `Detail`. Any related sub-components or providers should sit under the `Detail` namespace per the project's component conventions.
