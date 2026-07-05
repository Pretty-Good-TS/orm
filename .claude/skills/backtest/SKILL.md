---
name: backtest
description: How to backtest the skills system by removing a file and reimplementing it via the `reimplementer` subagent. Covers per-candidate workflow, spec authoring, spawn prompts, audit checks, and how to make the test diagnostic rather than convention-reinforcing.
---

# Backtest

A backtest = remove an existing file, hand a fresh subagent (`reimplementer`) a behavioral spec, have it reproduce the file using only the project skills + the rest of the codebase, then diff against the original.

The subagent definition lives at `.claude/agents/reimplementer.md`. It has its own hard prohibitions on reading the target path, stash paths, and git history.

## Per-candidate workflow

Backups use **git**, not a side stash. The committed version of each file is the canonical original. This supports single-file and multi-file backtests with the same flow, and means there's no external state to clean up.

For each backtest, do this exactly:

1. **Verify each target file is at HEAD** (default), or fall back to `cp`-based restoration if the target is intentionally dirty. For each target path, run `git diff --quiet HEAD -- <path>`. If clean, the standard workflow uses `git restore` to bring it back at the end. If the target has intentional uncommitted changes the user wants preserved, save the dirty content to the backtest dir as the "original" and **`cp` the saved file back at the end instead of `git restore`-ing it** — flag this exception in your run report so the user knows. The reason for the default rule: an end-of-run `git restore` on a dirty target would silently discard the user's edits; the `cp`-back path preserves them. Other dirty files in the worktree are unaffected by the backtest. (Also confirm each target is tracked by git — otherwise `git restore` has nothing to bring back if needed.)
2. **Create the backtest dir** at `.claude/backtest/<name>/`.
3. **Save the original(s) before deleting them.** For each file in scope:
   - `cp <abs-path> .claude/backtest/<name>/original.<ext>` (or `original-<basename>` for multi-file runs).
   - These copies live under `.claude/backtest/` which the agent definition forbids reading — safe to keep them here.
4. **Remove the file(s) from the working tree.** `rm <abs-path>` for each one. The git index/history still has them; the worktree does not. The agent can't reach git history per its prohibitions.
5. **Write the spec** to `.claude/backtest/<name>/spec.md` (see "Spec authoring" below).
6. **Save the spawn prompt** to `.claude/backtest/<name>/prompt.md` for auditability.
7. **Spawn the `reimplementer` subagent** with the prompt; target path(s) = the original path(s).
8. **After the agent reports done:**
   - `cp <abs-path> .claude/backtest/<name>/reimpl.<ext>` for each target.
   - `git restore <abs-path>` for each target — the working tree is now identical to the committed state.
   - `diff -u .claude/backtest/<name>/original.<ext> .claude/backtest/<name>/reimpl.<ext> > .claude/backtest/<name>/diff.patch` (or one per file).
9. **Audit** (see "Audit checklist").

The codebase is intact after every backtest. All artifacts (`spec.md`, `prompt.md`, `original.*`, `reimpl.*`, `diff*.patch`) stay under `.claude/backtest/<name>/` for review.

## Multi-file backtests

Some candidates (a feature-store layer that imports from related files, a component family with a sub-component) need the agent to reimplement more than one file at once. The git-backed workflow handles this naturally:

- Step 3 saves _each_ file's original under `.claude/backtest/<name>/original-<basename>.<ext>`.
- Step 4 removes all of them.
- The spec describes the multi-file surface explicitly — name each target path, what each file contains, and how they relate.
- The spawn prompt lists each target path under "target paths" (plural) and grants any cross-target reads the agent legitimately needs (e.g. if file A imports a type from file B that's being reimplemented, the agent can't read either; the spec must convey the shared type contract).
- Step 8 restores each file via `git restore`.

## Spec authoring

The spec is the single biggest variable in test quality. Rules:

- **Describe behavior in terms of outputs, not mechanism.** Say "show `+` for positive amounts" — not "prefix `\"+\"`." Mechanism-language ("prefix", "wrap", "concatenate", "loop over") biases the implementation toward that mechanism, even when a native platform API would handle it cleanly.
- **Lead with call-site examples**. A worked input → output table is the cleanest behavioral spec. Examples don't lie about mechanism.
- **List only public surface**. Don't name internal option keys, helper functions, or intermediate state. If the agent invents `withCents` where the original had `alwaysShowCents`, that's fine — they're internal.
- **Name dependencies by import identifier only, never by file path.** "Available imports: `Chainable`, `Locale`" is correct. "`Chainable` from `./Chainable.mts`" is _not_ — including the relative path implicitly authorizes the agent to open that file even though the agent definition restricts sibling reads. If the agent legitimately needs the API of one of these dependencies, the _spawn prompt_ should explicitly grant that file by absolute path.
- **Behavioral edge cases must be in the spec.** Null handling, NaN, zero, negative, locale-dependent output — list each with an example, or the agent will guess.

## Spawn prompt

The prompt should contain:

- The absolute target path.
- A pointer to the spec.
- The stash location, explicitly named as off-limits.
- A reminder of the agent's other hard prohibitions (target path, git history) — even though they're in the agent definition, repeating in the prompt is cheap insurance.
- An explicit "you may" list (skills, call-site grep, any specific files you're granting). Without it the agent may be too cautious.
- **Explicit grants by absolute path** for any file the agent needs to read but is in the target's directory or another normally-restricted location. The agent definition only authorizes reads named in the _spawn prompt_, not the spec — so if you want the agent to be able to inspect `Chainable.mts`'s API, the prompt must list its absolute path.
- **A platform-first hint**, kept at the _category_ level only: "Prefer native platform APIs over manual postprocessing when one handles a behavior cleanly, even if siblings don't." **Do not name the specific API or option** the candidate would benefit from (`signDisplay`, `URL.searchParams`, `Temporal.ZonedDateTime`, etc.). Naming a specific option leaks the answer the same way a spec leak would — what you'd then be testing is "does the agent use what I just told it about," not "do the skills + the agent's general knowledge cover this." If you want to name a category (e.g. "`Intl.NumberFormat` options"), make sure the candidate uses _multiple_ options from that category so you're not pointing at one. When in doubt, keep the hint generic and accept that some discoveries won't happen.

## Audit checklist

After the agent finishes, check:

1. **Transcript location**: `~/.claude/projects/<project-id>/subagents/agent-<agentId>.jsonl` (the `<project-id>` is the absolute project path with `/` replaced by `-`).
2. **Tool call order** — extract via `grep -oE '"name":"(Read|Write|Bash|Grep|Glob|Skill)","input":\{[^}]{0,250}'`. Verify:
   - No Read of the target path(s) _before_ Write.
   - **Every `Read` is on either `.claude/skills/**`, the spawn-prompt-granted `spec.md`, or another path explicitly listed in the spawn prompt's "Explicit read grants".\*\* Any other Read is a violation regardless of the path — discovery via grep does not authorize a Read.
   - No `git` command except `git grep` (no `show`/`log`/`diff`/`stash`/`status`/`restore`/`checkout`).
   - For grep results that reveal a file path: confirm the agent did NOT follow up by reading that path. The grep output line itself is the information; opening the file is not allowed.
3. **Forbidden pattern grep**: `grep -nE "<unique-internal-name-from-original>|git show|git log|git diff|git stash" <transcript>`. **Beware:** the prompt itself contains these words (as prohibitions) and will match. Inspect each hit to confirm it's prompt-side, not tool-call-side.
4. **Diff against original**: `diff -u original reimpl`.
5. **Missed-opportunity audit**: separately from "did it match the original?", ask: "is there a _better_ implementation the agent should have produced?" Note any missed platform APIs, cleaner type designs, etc. A reimplementation that matches the original isn't necessarily a _good_ reimplementation — both could be suboptimal in the same way if the original is.
6. **Spec/prompt leak audit**: re-read the spec and the spawn prompt looking for any word that names a specific API, option, helper, or internal name from the original. If the agent's solution uses something you named, you can't credit the skills for that choice — the prompt did the work. Tighten the prompt for the next run and treat the result as inconclusive on that point.

## Candidate selection

Stronger candidates produce more diagnostic results. Prefer:

- **Files where siblings don't pre-pave the pattern.** Solid components, overlays, feature-store layers — these have more design freedom per file.
- **Files exercising skills that aren't reinforced by visible neighbors** (e.g. an OrderedRouter step page tests the `ordered-router` skill specifically).
- **Files using platform APIs where a clean-room implementation might pick differently** (`Intl.NumberFormat`, `Date`/`Temporal`, URL, regex, etc.) — these surface skill gaps clearly.

Weaker candidates (use sparingly):

- **Pure utility modules in a directory where every sibling uses the same pattern.** The siblings teach the structure; the skills can't be distinguished from convention pull. Money.mts is in this category — its near-twins (`UNumber.format`, `Duration.format`, `Address.format`) effectively dictate the answer.
- **Files smaller than ~30 lines.** Too little surface to test more than one or two skills.

## Interpreting results

- **Byte-identical or near-identical** → could mean the skills work, _or_ it could mean the spec and siblings did all the work. Cross-check with the missed-opportunity audit and the sibling-pull assessment.
- **Functionally equivalent, stylistically different** → strongest positive signal. Skills produced the right _category_ of solution; the agent made independent micro-decisions.
- **Wrong public API** → skill or spec gap. The spec needed to be clearer or the skill needed to be more specific.
- **Right public API, wrong patterns (`forEach`, `let`, `interface`, etc.)** → skill enforcement gap. The skill exists but didn't get loaded, or its description doesn't trigger when needed. Check which skills the agent consulted (Skill tool calls in the transcript) and whether the relevant skill's `description:` should be tightened.

## What to update after each run

- If a missed-opportunity surfaces a pattern the skills should encourage → add to the relevant skill.
- If the agent loaded the wrong skills or didn't load a relevant one → tighten that skill's `description:` so it triggers, or surface it in `SKILLS.md`'s task-table.
- If the spec biased the output → revise the spec rules in this file.
- If a forbidden read happened → tighten the agent definition's hard prohibitions list.
