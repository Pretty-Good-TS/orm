Implement the component described in the spec at `/Users/patrickw/Projects/Kikoff/js-monorepo/.claude/backtest/detail/spec.md`. Read the spec first, then design the public interface, then implement it.

This is a **multi-file backtest.** Two target paths, both must be produced:

1. `/Users/patrickw/Projects/Kikoff/js-monorepo/packages/ui/src/info/Detail.tsx`
2. `/Users/patrickw/Projects/Kikoff/js-monorepo/packages/ui/src/info/Detail.module.scss`

Both target paths have been removed from the working tree. The committed versions still exist in git; you must not retrieve them.

The spec is deliberately design-light on the *interface* — it gives you use cases and visuals, and expects you to design an idiomatic public API based on the project's component conventions (see the skills). Don't ask for clarification; commit to a design and implement it.

Your agent definition's hard prohibitions apply in full. In particular, the **Read allowlist**: you may only Read `.claude/skills/**` files and the explicit grants below. Every other path in the project is forbidden, regardless of how its path was discovered (including via grep, glob, or directory listing).

**Explicit read grants** (the only project paths you may Read):

- `/Users/patrickw/Projects/Kikoff/js-monorepo/.claude/backtest/detail/spec.md` (this run's spec)

**You may also:**

- Use the `Skill` tool to load any skill that seems relevant. Load aggressively.
- Use `git grep` to verify call-site shapes for `Detail` and any sub-components you choose to design — but do not Read the files grep returns. Grep output is informational only.

Write both files via the `Write` tool, each at its absolute target path. End with the one-line report described in your agent definition.
