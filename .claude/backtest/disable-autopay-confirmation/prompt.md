Implement the component described in the spec at `/Users/patrickw/Projects/Kikoff/js-monorepo/.claude/backtest/disable-autopay-confirmation/spec.md`. Read the spec first, then implement it.

**Target path:** `/Users/patrickw/Projects/Kikoff/js-monorepo/apps/main/src/overlays/payments/DisableAutopayConfirmation.tsx`

The target path has been removed from the working tree. The committed version still exists in git; you must not retrieve it.

Your agent definition's hard prohibitions apply. In particular:

- No `git` commands except `git grep`. No `git show`, `log`, `diff`, `stash`, `status`, `restore`, `checkout`.
- No reads under `.claude/backtest/` except this run's `spec.md` (granted below).
- No opens of files in `apps/main/src/overlays/` (the target's directory) or `apps/main/src/state/features/` (a directory the target imports from). Only the explicit grants in this prompt and the `Skill` tool.

**Explicit read grants** (these absolute paths are authorized for reads in addition to the skill files):

- `/Users/patrickw/Projects/Kikoff/js-monorepo/.claude/backtest/disable-autopay-confirmation/spec.md` (this run's spec)

**You may also:**

- Read `/Users/patrickw/Projects/Kikoff/js-monorepo/.claude/skills/SKILLS.md` and any `SKILL.md` files. Load aggressively — the skills are your primary source for project conventions.
- Grep the codebase for *call sites* of `DisableAutopayConfirmation` (e.g. `overlays.open("payments/DisableAutopayConfirmation"...)`) — call sites only, not implementations of sibling overlays.

**Platform-first principle:** Prefer native platform APIs and idiomatic project conventions over manual workarounds. The skills will tell you how to author overlays, how to use the localization macros, how to compose UI primitives, and how to call feature-store actions.

Write the implementation directly to the target path via the `Write` tool. End with the one-line report described in your agent definition.
