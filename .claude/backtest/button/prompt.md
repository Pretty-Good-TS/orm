Implement the component described in the spec at `/Users/patrickw/Projects/Kikoff/js-monorepo/.claude/backtest/button/spec.md`. Read the spec first, then implement it.

This is a **multi-file backtest.** Two target paths, both must be produced:

1. `/Users/patrickw/Projects/Kikoff/js-monorepo/packages/ui/src/buttons/Button.tsx`
2. `/Users/patrickw/Projects/Kikoff/js-monorepo/packages/ui/src/buttons/Button.module.scss`

Both target paths have been removed from the working tree. The committed versions still exist in git; you must not retrieve them.

Your agent definition's hard prohibitions apply. In particular:

- No `git` commands except `git grep`. (Specifically: no `git show`, `git log`, `git diff`, `git stash`, `git checkout`, `git restore`, `git status`.)
- No reads under `.claude/backtest/` except this run's `spec.md` (granted below).
- No opens of files in `packages/ui/src/buttons/` — only the explicit grants in this prompt and the `Skill` tool.
- No browsing `packages/ui/src/` looking for similar primitives to copy.

**Explicit read grants** (these absolute paths are authorized for reads in addition to the skill files):

- `/Users/patrickw/Projects/Kikoff/js-monorepo/.claude/backtest/button/spec.md` (this run's spec)

**You may also:**

- Read `/Users/patrickw/Projects/Kikoff/js-monorepo/.claude/skills/SKILLS.md` and any `SKILL.md` files. Load aggressively — the skills are your primary source for project conventions.
- Grep the codebase for *call sites* of `Button` (e.g. `<Button variant=...>`, `import Button from "@repo/ui/buttons/Button"`) — call sites only, not implementation files. This is to verify the spec, not to find a reference implementation.

**Platform-first principle:** Prefer native platform APIs and idiomatic project conventions over manual workarounds. The skills will tell you how to author Solid components, write SCSS modules, and use class composition utilities — apply them.

Write both files via the `Write` tool, each at its absolute target path. End with the one-line report described in your agent definition.
