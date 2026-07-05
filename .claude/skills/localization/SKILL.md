---
name: localization
description: How user-facing strings are localized — @repo/localization Babel macros (t``, Trans), gettext .po files. Use whenever you write or edit user-facing copy.
---

# Localization

## Stack

- **`@repo/localization`** — runtime + Babel macros for tagged template translation.
- **gettext `.po`** files — translation catalogs.
- **`gettext-parser`** — load `.po` at build time.
- Apps load translations through a Vite plugin (`loadTranslations()` in an app's `app.config.mts`).

Translation IDs are derived from the source string via a stable hash (`generateId(key)` in `@repo/localization/utils/Message`), so you write the English string at the call site and the macro replaces it with a lookup.

## Writing translatable strings

Use the macros — never construct strings to translate by hand.

### Strings

```ts
import t from "@repo/localization/string.macro";

const greeting = t`Welcome back`;
const message = t`You have ${count} new messages`;
```

The `t` macro:

- Takes a tagged template literal.
- Looks up the (hashed-id) translation at runtime.
- Interpolates the placeholders.

### JSX

```tsx
import Trans from "@repo/localization/jsx.macro";

<Trans>
  Hi, {user.name}, you have {count} messages.
</Trans>;
```

`Trans` preserves rich JSX (links, bolding) — translators reorder the segments, not the markup.

## Source-string conventions

- Write the canonical English string. Don't add IDs by hand.
- Use sentence case. Don't pre-translate.
- Reuse the same string when the meaning is the same — they collapse to one ID.
- Don't concatenate translated fragments (`t`Hello ` + name`). Interpolate inside one template (`t\`Hello ${name}\``).
- Avoid string literals that depend on rendering-time logic (e.g. branching the verb on plurality). Use ICU plural syntax inside the template if you must.

## Adding a new locale

1. Add the `.po` file to `packages/translations/src/locales/<locale>.po`.
2. The Vite plugin picks it up automatically — no manifest edit needed.
3. Run `pnpm translations check-ids` to verify ID coverage.

## Updating English source strings

When the canonical English changes:

- The hash ID changes — translators get a new untranslated row in their catalog.
- Don't change the English freely if the meaning is the same; consider whether the old translations should carry over (merge the new ID into the existing catalog with the prior translation).

## Don't

- Don't use raw strings for any user-facing copy that ships to production. Internal-tool strings can stay untranslated, but err toward translating.
- Don't write a custom `format(...)`-style helper for translatable strings; the macros handle interpolation.
- Don't translate code-facing strings (analytics event names, log messages, error codes). Those stay in English.
