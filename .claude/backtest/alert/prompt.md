Implement the component described in the spec at `/Users/patrickw/Projects/Kikoff/js-monorepo/.claude/backtest/alert/spec.md`. Read the spec first, then design the public interface, then implement it.

**Target path:** `/Users/patrickw/Projects/Kikoff/js-monorepo/packages/ui/src/info/Alert.tsx`

This is a single-file backtest. The target path has been removed from the working tree. The committed version still exists in git; you must not retrieve it.

The spec is design-light on the *interface* — it gives you use cases, behavior, and visuals, and expects you to design an idiomatic public API based on the project's component conventions (see the skills). Don't ask for clarification; commit to a design and implement it.

Your agent definition's hard prohibitions apply in full. In particular, the **Read allowlist**: you may only Read `.claude/skills/**` files and the explicit grants below. Every other path in the project is forbidden, regardless of how its path was discovered (including via grep, glob, or directory listing).

**Explicit read grants** (the only project paths you may Read):

- `/Users/patrickw/Projects/Kikoff/js-monorepo/.claude/backtest/alert/spec.md` (this run's spec)
- `/Users/patrickw/Projects/Kikoff/js-monorepo/packages/ui/src/global/typography/icons/README.md` (the icon name → codepoint reference; consult to translate the icon names in the spec into PUA escape sequences)

**You may also:**

- Use the `Skill` tool to load any skill that seems relevant. Load aggressively — the `icons` skill in particular covers how to write icon literals in source.
- Use `git grep` to verify call-site shapes for `Alert` — but do not Read the files grep returns. Grep output is informational only.

Write the file via the `Write` tool. End with the one-line report described in your agent definition.
