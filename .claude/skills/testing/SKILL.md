---
name: testing
description: How tests are organized and run in this monorepo — Vitest, co-located test files, what to mock vs not. Use when adding or modifying tests.
---

# Testing

## Framework

**Vitest** for everything. Configured per-package (most packages have a `vitest.config.ts` or rely on defaults). The root `test` script fans out across the workspace via Turbo:

```bash
pnpm test          # all packages, parallel
pnpm <pkg> test    # single package
pnpm <pkg> test:watch
```

## File layout

Tests are **co-located** with the code they cover. Two conventions exist in the repo:

- **`Foo.test.ts`** sibling to `Foo.ts` (preferred — easiest to find).
- **`src/_test_/foo.test.ts`** under a package's `_test_/` directory (used by `@repo/utils` and `@repo/utils-client`).

Either is acceptable; match the surrounding package.

Test file extension matches the file under test (`.ts` ↔ `.test.ts`, `.tsx` ↔ `.test.tsx`, `.mts` ↔ `.test.mts`).

## Shape

```ts
import { describe, expect, test } from "vitest";

import UArray from "../UArray.mts";

describe("UArray", () => {
  test("ensure wraps non-arrays", () => {
    expect(UArray.ensure(1)).toEqual([1]);
  });

  test("ensure passes arrays through", () => {
    expect(UArray.ensure([1, 2])).toEqual([1, 2]);
  });
});
```

Prefer `test(...)` over `it(...)` for consistency.

## Mocking

- Mock at the **boundary** — external HTTP, browser APIs, Stripe SDK, analytics SDKs, time (`vi.useFakeTimers()`).
- Don't mock internal modules. If a module is hard to test without mocking, it usually means responsibilities are tangled — refactor before reaching for the mock.
- For HTTP, use the actual `@repo/rest` client against `vitest`'s `vi.spyOn(globalThis, "fetch")` or `msw`, depending on package conventions.

## Solid components

Solid components are testable via `@solidjs/testing-library` (when added) or by direct rendering with `render` helpers. There aren't a ton of component tests in-tree — match what an existing component test in the same package does, or focus tests on the pure logic (hooks, accessors, derived state) rather than rendered output.

## Async

`async`/`await` in tests is standard. Use `vi.waitFor(() => expect(...).toBe(...))` for assertions that need to settle after an effect.

## Snapshots

Used sparingly, mostly for code-generation output (Babel plugins, codegen packages). Update with `vitest -u` or `pnpm <pkg> test -- -u`. Review snapshot diffs carefully — a passing snapshot doesn't mean correct behavior.

## What's important to test

Lean toward testing:

- Pure utilities (anything in `@repo/utils*`).
- Codecs / parsers (round-trip tests).
- Feature-store actions (state transitions, accessor outputs).
- Babel/Vite plugins (snapshot of transformed output).
- Edge cases in domain primitives (`Money`, `PhoneNumber`, `DateRange`).

Lean away from:

- Trivial getters / one-line components.
- Tests that mirror the implementation 1:1 with no behavior assertion.

## Running specific tests

```bash
pnpm <pkg> test path/to/file.test.ts
pnpm <pkg> test -t "ensure"        # filter by test name
pnpm <pkg> test:watch              # interactive
```

## Don't

- Don't introduce a second test framework (Jest, Mocha, etc.). Vitest is the standard.
- Don't write integration tests that hit live external APIs in CI. Mock at the network boundary.
- Don't commit `*.snap` updates without inspecting the diff.
- Don't disable tests with `.skip` without a TODO comment pointing at the issue.
