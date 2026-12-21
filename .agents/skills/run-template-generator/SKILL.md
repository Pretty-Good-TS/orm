---
name: run-template-generator
description: Run `pnpm generate` (the @repo/template-generator CLI) to scaffold a new workspace package/app non-interactively. Use when asked to generate, scaffold, or create a new package/app, run the template generator, or when `pnpm generate` hangs/blocks with no output.
---

# Run `pnpm generate` (template generator)

`pnpm generate` scaffolds a new workspace package or app from `packages/template/`
(copies the template, applies replacements, registers a pnpm alias in the root
`package.json`, and — for deno packages — adds the package to the root
`deno.jsonc` workspace). It's a Deno + `@effect/cli` program; `pnpm generate`
just runs `deno run -A packages/template-generator/src/commands/generate.ts`.

**It is interactive.** After scaffolding it asks **`Run \`pnpm install\`? (Y/n)`**
via a prompt. From an agent or any non-TTY context, that prompt **blocks
forever** unless you pass `--yes`/`-y` (assume yes) or `--dry-run` (skip it).
This is the #1 reason it "hangs."

All commands below run from the **workspace root** `js/` (where the `generate`
script is defined). Paths are relative to `js/`.

## Prerequisites

Already present in this repo's toolchain (`.tool-versions`): **deno 2.x, pnpm
10.x, node 22**. Nothing extra to `apt-get` — the CLI runs out of the box. (You
may see `WARN Unsupported engine ... node 22` if your node is older; harmless.)

If workspace deps aren't linked yet: `pnpm install` (≈3s).

## Build

None. `pnpm generate` runs the TypeScript directly through Deno.

## Run (agent path)

**Always pass `-y`/`--yes` or `--dry-run`. Never run a bare `pnpm generate
package …` from an agent — it will block at the install prompt.**

```bash
# Preview first (no writes, no prompt) — recommended to inspect what it'll do:
pnpm generate package my-thing --deno --dry-run </dev/null

# Real, non-interactive (auto-confirms the install prompt):
pnpm generate package my-thing --deno --yes </dev/null
```

- Subcommand is `package`; the name is kebab-case and becomes `@repo/my-thing`.
- `--deno` includes the deno flag files (`deno.gen.ts`) and registers the
  package in the root `deno.jsonc` workspace (needed for its `@repo/*` imports
  to resolve under Deno).
- `-y`/`--yes` assumes yes for the install prompt. `-o <dir>` overrides the
  output directory.
- `</dev/null` is an extra safeguard: `-y`/`--dry-run` already avoid the prompt,
  but closing stdin guarantees a stray prompt can't silently wait for input.

`pnpm template …` is the sibling CLI (same flags, including `-y`).

## Run (human path)

A human in a real terminal can just run `pnpm generate package my-thing --deno`
and answer the `Run pnpm install? (Y/n)` prompt interactively. Useless from a
script/agent (no TTY to answer) — use `--yes` there.

## Gotchas

- **Hangs at the install prompt without `-y`/`--dry-run`.** The scaffold has
  *already been written* by the time it blocks — you'll see the `create …`/
  `finish` lines, then nothing. It's waiting on `Run pnpm install? (Y/n)`, not
  doing work. (Confirmed: a bare run under `timeout 15 … </dev/null` times out
  at the prompt with the package dir already created.)
- **`--dry-run` takes a different code path** — it skips `installDependencies`
  entirely, so it never reaches the prompt. Great for previewing, but it does
  **not** exercise the prompt; only a real `--yes` run does.
- **A real generate mutates the repo root, not just the new dir:** it appends a
  pnpm alias to the root `package.json`, and with `--deno` appends
  `*packages/<name>` to the root `deno.jsonc` `workspace` array, and runs
  `pnpm install` (touches `pnpm-lock.yaml` / `deno.lock`). `--dry-run` logs
  these as `update package.json` / `update deno.jsonc` without writing.
- **`pnpm install` peer-dep warnings** (vinxi/vite/esbuild, capacitor, connectrpc)
  scroll by during a real generate — pre-existing in this repo, not caused by
  generation.

## Troubleshooting

- **"It hangs / no output after the `finish` line."** It's at the
  `Run pnpm install?` prompt. Kill it, re-run with `--yes` (to install) or
  `--dry-run` (to skip). This is the expected non-interactive failure mode.
- **`timeout` returns 124.** Same thing — a prompt blocked. Re-run with `-y`.
- **Generated `@repo/<name>` doesn't resolve under Deno.** You generated without
  `--deno`, so it wasn't added to the root `deno.jsonc` workspace. Re-generate
  with `--deno` (or add `*packages/<name>` to `deno.jsonc` `workspace`).
