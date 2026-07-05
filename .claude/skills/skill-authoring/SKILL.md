---
name: skill-authoring
description: How to write, scope, and organize files under .claude/skills/ — single-responsibility scoping, content that maximizes agent effectiveness (cut noise, keep rationale and contested-convention stances), description-field quality, decision-criteria framing, generalizing from the prompt, good/avoid pairs, cross-referencing, keeping SKILLS.md in sync. Use when creating a new skill, editing an existing one, or deciding where a piece of guidance belongs.
---

# Skill authoring

A skill is loaded as instructions for an AI agent doing a task. Its job is **to make that agent as effective as possible** at that task. Include anything that serves that goal; cut anything that doesn't. Content loads into context every time the skill triggers, so a line that doesn't improve the agent's effectiveness isn't neutral — it costs tokens and dilutes the signal around it.

## Scope: one conceptual responsibility per skill

Each skill owns exactly one well-defined concept. Before adding content, find the skill whose responsibility _exactly_ matches it. If none does, **create a new skill** — don't append it to a loosely-related one.

- **Scoping accuracy is token efficiency.** When a skill is precisely scoped, only the relevant one loads for a given task. A grab-bag skill drags unrelated content into context every time it's pulled.
- **Place content by what it's about, not where it's convenient.** General code style (comments, immutability) does not belong in `typescript-conventions` just because the code is TypeScript — it applies regardless of the type system, so it lives in `code-style`. Ask: "what is the narrowest concept this content is _about_?" and put it in the skill that owns that concept.
- **Signs of mis-scoping:** content that applies more broadly than the skill's name (a language-general rule inside a language-specific skill); two unrelated concepts under one file; a "Don't" bullet that belongs to a different domain than the rest of the file.
- **Signs of over-fragmentation:** a skill covering a single short topic with no independent reason to load. Until a topic has enough distinct content to stand alone, keep it as a section in the closest-fitting skill and split it out later.
- **One home per fact.** A pattern is documented in exactly one skill. Other skills that touch it link to that skill rather than restating it. Duplicated guidance drifts out of sync.

When you move, split, or rename a skill: update `SKILLS.md` (the index) and fix every cross-reference that pointed at the old location.

## Content: maximize effectiveness, cut the noise

**The test for any sentence:** "Does this make the agent more effective at the task?" Effectiveness is broad — it includes producing correct output, choosing well between options, applying a rule in a situation the skill didn't spell out, and recognizing when an exception applies. If a sentence does none of those, it's noise; cut it.

The categories below _usually_ fail that test — but each has a form that passes, noted inline. Judge by the test, not by the category label.

- **Popularity / frequency** — "X is common", "the dominant pattern", "rarely used", "X outnumbers Y". Frequency doesn't tell the agent what to do, and it actively misleads: "X is uncommon" discourages X even when X is the right choice. State the decision rule instead. (Earns a place only when the count _itself_ is the actionable signal — rare.)

- **History** — "this is older code", "introduced in v2", "hasn't accumulated examples yet". How the codebase got to its current state doesn't change what to write now. Keep only the directive the history implies: "legacy `interface Props` exists — don't copy it" is a rule; "we used to do it differently" is not.

- **Praise without criteria** — "X is preferred", "X is the recommended pattern" with nothing attached. A bare preference makes the agent guess the boundary. The fix is to _add the criterion_ ("use X when…, Y when…"), not to drop the topic.

- **Reassurance / encouragement** — "you don't need precedent", "this is fine to do". Permission-giving aimed at an anxious author, not a rule for the agent. If something is allowed, state the rule that allows it. (The one useful form corrects a likely misconception — "X is safe here even though it looks unsafe, because Y" — which is really rationale; see below.)

- **Self-referential narration** — "this section exists because backtests showed…", "we document this because it matters". Commentary about the artifact, addressed to the author/reviewer rather than the agent doing the task.

### Keep content portable — no machine- or person-specific references

Skills are committed and shared with everyone who clones the repo. A reference tied to one person's machine, home directory, or personal setup is wrong in a shared artifact: it doesn't apply to other readers and silently misleads them. Never include:

- Absolute home or user paths — `/Users/<name>/…`, `/home/<name>/…`, a literal username anywhere.
- Per-user tool/config locations — local memory dirs, personal dotfile paths, an individual's editor or shell config.
- Anything that's true only of the author's environment rather than the repo.

Refer to repo-relative paths (`packages/utils/src/…`, `.claude/skills/…`). When a path genuinely must reference a per-user location that's identical in structure for every user (e.g. a tool's standard data dir), use `~`-relative form with placeholders (`~/tool/<project-id>/…`) and never a concrete username — but prefer not to depend on such paths at all.

### Capture asserted rules — corrections are skill input, not one-offs

When the user states a rule, stance, correction, or preference — in a task, a code review, an offhand "we always/never do X" — that is **primary input for a skill**, not a one-time instruction to satisfy and forget. If it applied once it will apply again to the next agent doing similar work. Record it in the skill that owns the concept (creating one if none fits), generalized per "Generalize from the prompt" below.

This is the main way skills accrue: a correction surfaces a convention the skills didn't yet capture. Treat "the user just asserted something about how code here should look or work" as a trigger to update a skill, the same way a diverging backtest is (see "Relationship to `backtest`").

### Keep rationale that aids judgment

Explaining _why_ a rule exists is not noise — it's often what makes the agent effective in the cases the skill didn't enumerate. Rationale lets the agent apply a rule correctly in a novel situation, recognize a legitimate exception instead of cargo-culting, and avoid "fixing away" a rule whose purpose it doesn't see. Include the reason whenever the rule's rationale isn't self-evident and would change how the agent applies it. Cut only rationale that's purely about the artifact (the self-referential narration above) or that the rule already makes obvious.

### State the project's position on contested conventions

Don't spend tokens teaching what the agent reliably gets right unprompted — what `Array.map` does, how `async`/`await` works. But **"the agent already knows this" is not the same as "general practice already settles this."** Where conventional wisdom is split — several defensible approaches, and which one you'd hear depends on who you ask — pinning down _this project's_ stance is high-value even when the stance isn't unique to the repo. A reader's prior could point any of several directions; the skill's job is to remove that ambiguity. State the project's position on any contested convention; skip only what's both well-known _and_ uncontested.

## Generalize from the prompt

Skill content almost always originates from a specific instance — a prompt, a single code example, a particular phrasing the user used to explain a point. **Your job is to extract the underlying concept and write the skill at that level**, not to transcribe the instance.

- **Understand the concept, then state the rule.** A user says "use `createSignal()` not `createSignal<T | undefined>(undefined)`." The concept is "don't redundantly widen-and-pass-undefined when the no-arg form infers it." Write _that_, then illustrate — don't just paste the one line back.
- **Don't copy the prompt's wording.** The phrasing the user reached for was tuned to communicate to you in the moment; it isn't necessarily the clearest framing for a reader who arrives cold with different surrounding context. Re-state in the skill's own consistent voice.
- **Cover the sibling cases the prompt didn't mention.** If the concept implies adjacent rules, include them. "Prefer `Range(n)` over a counted `for` loop" also implies "prefer `Range(n).map(...)` over `Array.from({ length })`" — the underlying idea is "`Range` is the standard integer-sequence source," so the skill should cover both faces of it, not just the one the prompt raised.
- **Find a better example than the prompt's, if one exists.** The prompt's example was chosen for the conversation, not for the skill. A good skill example is minimal, isolates the single distinction, and is representative of real usage. Prefer an example drawn from (and verified against) the actual codebase over a hypothetical, and over the prompt's incidental one.
- **Generalization test:** would the rule read correctly and completely if the originating prompt had never existed? If it only makes sense to someone who saw the prompt, it's under-generalized.
- **Don't over-generalize.** Claiming more than the concept supports is its own failure — keep the rule's scope to what's actually true, and note the boundaries/exceptions.

This is the authoring-side analogue of the `code-style` rule against comments that restate prompt context: the prompt is scaffolding for understanding, not content to copy into the artifact.

## Framing: decision criteria, not preferences

When a skill presents a choice, frame it as conditions, not a ranking.

- Good: "Use a variant union when the cases are mutually exclusive; use a flag when the dimension is additive."
- Avoid: "Variants are preferred over flags."

For choices with more than two options, give a decision tree. The reader should be able to land on the right answer from the criteria without having seen the codebase.

When the codebase is internally inconsistent, the skill states the **intended** convention and notes that legacy counterexamples exist but shouldn't be copied — so a reader who greps and finds the old pattern isn't misled.

## Show, don't just tell

Pair principles with minimal, focused code:

```ts
// Good — <the one distinction being taught>
...

// Avoid — <the specific mistake>
...
```

Keep each pair narrow to the single point. Don't let examples sprawl into unrelated detail; that reintroduces noise.

Lead a skill (or section) with the concrete template when there is one — the reader fills it in. Decision criteria and "Don't" lists come after.

### Verify every API the skill names

Every symbol an example invokes — a namespace method (`UArray.sum`), a utility (`Object.fromEntries`), a hook, a helper — must be **confirmed to exist with that signature** before it goes in a skill. The danger is acute precisely because skill examples are _hypothetical_: when you write an example to illustrate a rule, it's natural to reach for a plausible-sounding call like `UNumber.sum(items.map(...))` — and a plausible name that doesn't exist is worse than no example, because the skill is the agent's source of truth and the agent will reproduce the fabricated call verbatim.

Before committing any example:

- **Grep the source for each non-trivial symbol** — `grep "export.*sum" packages/utils/src/UArray.mts` — and confirm the name, the namespace it lives under, and the argument order. Don't assume `X.sum` exists because `X.sum` _would be reasonable_; check.
- **Match the real signature.** `UArray.sum(arr, (i) => i.amount)` takes the subject first and a selector — not a pre-mapped array. Getting the shape wrong teaches the agent the wrong call.
- **Prefer a real call site** copied (and then minimized) from the codebase over one you compose from memory.
- **Globally-augmented natives count as real APIs.** `Object.fromEntries` / `Object.groupBy` are typed via `ObjectConstructor` augmentation in `@repo/utils` — use the native name, not an invented `UObject.fromEntries`.

This is the highest-severity authoring error: noise wastes tokens, but a fabricated API produces broken code every time the skill triggers.

## The description field

The frontmatter `description` is the **discovery mechanism** — it's matched to decide whether the skill loads. Write it to trigger reliably:

- List concrete triggers: symbols (`createForm`, `useOverlay`), file types (`.tsx`, `.module.scss`), task verbs (adding a route, calling a backend).
- Say when to load. If there's a common case where it should _not_ load, say that too.
- Phrase the trigger from the reader's standpoint: "Use when …".

A skill that never gets discovered does nothing; the description earns its discovery.

## Structure

- Open with the most actionable content — the template, the canonical shape.
- Group sub-concepts under `##` / `###`. Each heading is a thing a reader might be looking for.
- Use good/avoid pairs for anything with a tempting wrong version.
- End with a `## Don't` list for anti-patterns that prevent real mistakes — not a restatement of the body.
- Cross-reference sibling skills (`see \`forms\``) instead of duplicating their content.

## Keep `SKILLS.md` in sync

`SKILLS.md` is the index — the task → skill table, per-skill list, and frequently-missed-gotchas list. It is **not** auto-loaded (only each skill's frontmatter `description` is; the root `CLAUDE.md` tells agents to open `SKILLS.md` and load the relevant skills). Keep it current so it routes correctly once read. When you add, rename, or re-scope a skill:

- Add/update its row in the task → skill table.
- Add/update its one-line entry in the by-skill list.
- If the change is a frequently-missed gotcha, add it to the gotchas list.
- One line per skill in the index — never put skill _content_ in the index.

## Relationship to `backtest`

`skill-authoring` is about _writing_ skills. `backtest` is about _validating_ whether they're complete enough to reproduce real code. Backtest results are the primary signal for what to fix here: a reimplementation that diverges, over-annotates, or misses a pattern points at a specific skill gap. Feed those findings back into the relevant skill — tightening the content, not just the agent.

## Don't

- Don't add a skill whose responsibility overlaps an existing one — extend the existing skill or carve a cleaner boundary between them.
- Don't restate a pattern that already lives in another skill — link instead.
- Don't include content that documents the codebase's history or popularity, or that narrates the artifact itself — but do keep rule rationale that helps the agent apply or except a rule, and the project's stance on conventions where general practice is split.
- Don't write a description so vague it never triggers (or so broad it always does).
- Don't transcribe the prompt's wording or its example verbatim — generalize the concept and find a better, codebase-grounded example.
- Don't name an API you haven't verified exists with that signature — grep the source first; a fabricated `X.sum` produces broken code every time the skill triggers.
- Don't include machine-, user-, or setup-specific references (absolute home paths, usernames, personal config locations) — skills are shared; keep paths repo-relative and portable.
- Don't treat a user's asserted rule or correction as a one-off — capture it in the owning skill so it applies to the next agent too.
- Don't leave `SKILLS.md` or cross-references stale after moving content.
