---
name: icons
description: The AppIcons icon font — how icons appear in source, how to render them, sizes, and the automatic escape-conversion workflow that makes PUA characters visible to AI tooling.
---

# Icons

Icons are rendered as glyphs in a custom font (`AppIcons`), not as SVG components. An icon is a **single Private Use Area Unicode character** placed inside an element styled with `icon:<size>`.

## At rest vs. in flight

Icon characters are PUA codepoints (U+F101, U+F102, ...). VSCode-based editors render them live via the `vscode-icon-glyphs` extension (`apps/vscode-icon-glyphs`, auto-installed via `.envrc`); other editors (JetBrains, terminals) use the OS-installed `AppIcons` font the icon generator installs (`installToSystem`) and pick up changes on restart; plain-text, diff, and raw-text tools **show them blank**.

This project wires bidirectional conversion hooks in `.claude/settings.json`:

- **Before** any `Read` or `Edit`, literal PUA characters in the target file are converted to `\u<XXXX>` escape sequences on disk. The `Read` then surfaces visible escapes (``) instead of empty space.
- **After** any `Read`, `Edit`, or `Write`, the file is converted back to literal PUA characters — the canonical at-rest form for editor glyph rendering.

The transform is bidirectional and lossless -- it escapes any Private Use Area character (U+E000-U+F8FF), independent of any specific font. Only `Read`/`Edit`/`Write` invoke it; `Grep` and `Bash cat`/`sed` see the at-rest form (literal chars, invisible in raw text). Prefer `Read` when you need icon visibility.

If the converter ever leaves a file in escape form (e.g. session crash mid-write), normalize it:

```bash
deno run -A .claude/hooks/icons.ts to-chars <file>
```

The hook at `.claude/hooks/icons.ts` is a thin wrapper -- the transform (and the font-generation machinery) live in the repo-agnostic `@repo/icons` package.

### PUA characters and regex literals

The escape/unescape hook only rewrites PUA characters inside **string, template, and JSX literals** (the node types `transformSource` visits) — **not** regex literals. A PUA char inside a `/.../` regex literal is outside the round-trip: it's never surfaced as `\uHEX` on `Read` and never restored on `Write`, so it reads as blank to the agent and gets silently dropped on the next full-file rewrite (this once collapsed `PUA_RE` to an empty class that matched nothing).

Put the pattern in a **string** built with `new RegExp(...)` rather than a `/.../` regex literal — then it's just another icon-bearing string that gets the normal `\uHEX` escape round-trip. See `apps/vscode-icon-glyphs`'s `PUA_RE` for the exact form.

## How to write icons

When emitting JSX that contains an icon, write the **escape sequence form** in a JS string. The hook converts it to a literal PUA character after the Write/Edit:

```tsx
<span class="icon:medium">{""}</span>   {/* Arrow-Left */}
<div class="icon:small color:moderate">{""}</div>   {/* Close */}
```

In JS string contexts (object values, function arguments), use `"\u<XXXX>"` directly inside the string literal:

```tsx
const iconByType = {
  error: "",
  warning: "",
  info: "",
} as const;
```

`&#xF107;` (HTML numeric entity in JSX text) also works since JSX text decodes HTML entities at compile time — but the `{"\u<XXXX>"}` form is preferred since the hook can convert it bidirectionally with the literal char form.

## Sizes

The `icon:<size>` utility classes resolve to (from `packages/ui/src/global/typography/icons/sizes.scss`):

| Class          | Font-size |
| -------------- | --------- |
| `icon:xsmall`  | 12px      |
| `icon:small`   | 18px      |
| `icon:medium`  | 24px      |
| `icon:large`   | 40px      |
| `icon:x-large` | 48px      |

There's also a `--icon-<size>` CSS custom property for each, available on `#global-root`.

## Where the codepoints live

The canonical manifest is `packages/ui/src/global/typography/icons/assets/fonts/AppIcons.json` (icon-name → decimal codepoint). The human-readable index is `packages/ui/src/global/typography/icons/README.md`. Common ones:

| Icon          | Codepoint |
| ------------- | --------- |
| Error         | ``       |
| Info          | ``       |
| Warning       | ``       |
| Location      | ``       |
| Checkmark     | ``       |
| Arrow-Right   | ``       |
| Arrow-Left    | ``       |
| Chevron-Right | ``       |
| Chevron-Left  | ``       |
| Close         | ``       |
| Add           | ``       |
| Settings      | ``       |
| Search        | ``       |
| Mail          | ``       |
| Phone         | ``       |
| Calendar      | ``       |

For anything not listed, look up the codepoint via the JSON manifest or README and use `\u<HEX>` form.

## Adding a new icon to the font

1. Drop an SVG into `packages/ui/src/global/typography/icons/assets/glyphs/<Icon-Name>.svg`. Strip everything except the `<svg>` wrapper and the path data. Use Title-Case kebab names (`Star-Outline.svg`).
2. The `AppIcons.gen.ts` watcher regenerates the hashed `AppIcons.<hash>.woff2`/`.ttf`, updates `AppIcons.json` (codepoints) + the README, and rewrites the `@font-face`. The `vscode-icon-glyphs` extension watches the glyphs + manifest and re-renders the new icon live — no editor reload.
3. Use the new codepoint in `\u<HEX>` form.

## Authoring guidance

- **Always write the `\u<HEX>` escape form** in source. The hooks normalize to literal PUA chars after your Write/Edit; the at-rest form on disk is what the editor renders as glyphs.
- **JSX text content**: wrap as a JS-string expression — `{""}`. Plain `` inside JSX text is six literal characters, not an escape.
- **One character per element.** Combining icons in a single span breaks sizing/centering.
- Pair with `color:<token>` (e.g. `color:moderate`, `color:success`) for color — the icon font is monochrome and inherits `color`.
- For interactive icons (close buttons, etc.), use `<OverlayClose>` / `<BackButton>` / `<TextInput.Action>` rather than a bare span — they handle hit area + a11y.

## Don't

- Don't try to emit a literal PUA character directly — AI tooling can't type or paste them. Always use the `\u<HEX>` escape form; the hook converts.
- Don't write SVG icon components for things that exist in the font. The font is the convention; one-off SVGs fragment the system.
- Don't apply font-related styles (`font-size`, `font-weight`) inline to an icon element — `icon:<size>` already sets them. Override only via a different size class.
- When refactoring around icon-bearing JSX (after the file is at-rest in literal form), don't delete the apparent emptiness between icon-classed tags. If the diff before your edit had a single character between `>` and `<`, preserve it. The conversion hooks help here — if you Read/Edit the file, you'll see the escape form.
