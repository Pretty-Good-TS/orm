---
name: error-handling
description: How errors flow through the app — ErrorProvider, useError, ErrorBoundary at the root, Telemetry.captureError, feature-store ErrorContext, the Form catch. Use when adding async work or anything that can fail.
---

# Error handling

There are **three layers** that catch errors. Know which one owns each kind:

1. **`@solidjs/web` `ErrorBoundary`** at the app root — catches render-time exceptions, decides reload-vs-display.
2. **`useError().capture(e)`** — explicit, in-feature error capture (logged + sent to telemetry, optionally surfaced to the user via the configured handler).
3. **`Telemetry.captureError(e, options?)`** — direct telemetry call when you've handled the error locally but still want it logged in Sentry.

Plus two automatic catches:

- **`<Form>`** swallows `createForm.ValidationError` (validation noise) and forwards everything else to `useError().capture` (see `forms`).
- **Feature-store actions** — uncaught throws flow to the configured `ErrorContext` (`FeatureStore.configure({ ErrorContext, useCaptureError })` at app boot).

## Decision tree

```
Did the error originate in render code? → ErrorBoundary (already set up).
Did it originate in an event handler / async action?
  ├─ Inside a <Form>? → just throw; <Form> captures it.
  ├─ Inside a feature-store action that fails the operation?
  │     → throw new Error(t`...`); FeatureStore routes it to ErrorContext.
  ├─ Inside any handler where the user should see something?
  │     → useError().capture(e)
  └─ Inside background code where we don't want a user-facing toast,
     but Sentry should know? → Telemetry.captureError(e, { tags: {...} })
```

## ErrorBoundary (root)

Defined in `apps/<app>/src-shared/SharedRootRouter.tsx`. It catches render exceptions and:

- Distinguishes router-state corruption (`"path"` / `"match"` errors) and reloads.
- Sends everything else to `captureException` (Sentry) and rethrows so dev sees the boundary fallback.

Don't add another `ErrorBoundary` unless you have a specific subtree that should swallow errors.

## ErrorProvider / useError

`ErrorProvider` (from `@repo/ui/error/ErrorProvider`) defines a `capture(e)` that logs + forwards to the app's `onError`. Apps wire it once at the root.

```tsx
// inside a feature
import { useError } from "@repo/ui/error/ErrorProvider";

function ImportantStep() {
  const error = useError();

  return (
    <Button
      onClick={async () => {
        try {
          await doRiskyThing();
        } catch (e) {
          error.capture(e);
        }
      }}
    >
      Do
    </Button>
  );
}
```

Use `useError().capture` when:

- You're outside a `<Form>` (which captures for you).
- You're outside a feature-store action (which routes to ErrorContext for you).
- You need explicit control over what gets reported (e.g. wrapping a third-party SDK call).

## Throwing from a feature-store action

Inside an action, **`throw new Error(t\`Translated user-facing message\`)`** — feature-store catches it via the configured `ErrorContext` and surfaces it. Use translated messages for anything a user will see; English-only operational errors are fine for internal-only paths.

Common pattern — throw a translated error for the cases you handle, and re-`throw` after firing analytics:

```ts
async fetchY() {
  try {
    const y = await api.y.GET({});
    if (!y) throw new Error(t`Not found.`);
    mutations.setY(y);
  } catch (e) {
    track.y.fetch("failure", { errors: [e?.message] });
    throw e;     // rethrow so ErrorContext captures it
  }
},
```

Don't swallow the error after analytics — re-`throw` so the boundary upstream owns the user-facing handling.

## Telemetry.captureError

For "log this to Sentry but don't bother the user":

```ts
import Telemetry from "@repo/telemetry";

try {
  navigator.clipboard.readText();
} catch (e) {
  Telemetry.captureError(e as Error, {
    tags: { feature: "paste-fallback" },
    extra: { context: "..." },
  });
  // continue with a fallback
}
```

`Telemetry.captureError(e, options)`:

- `options.level` — Sentry severity (`"fatal" | "error" | "warning" | "log" | "info" | "debug"`).
- `options.tags` — searchable in Sentry.
- `options.extra` — additional payload (not searchable).
- Adds a `bypassSuppression: true` tag by default — meaning the error is logged even if suppression rules would normally drop it.

`Telemetry.withScope(fn)` runs `fn` with a fresh Sentry scope for grouped tagging.

## `<Form>` error capture

`<Form>` (from `@repo/ui/inputs/Form`) does:

```ts
try {
  await onSubmit(...);
  // success animation
} catch (e) {
  if (e instanceof createForm.ValidationError) return;  // silent
  if (e == null) return;                                // silent
  error.capture(e);                                     // forwards
}
```

So inside `handleSubmit(async (e, data) => { ... })`:

- Throw `createForm.ValidationError(...)` to short-circuit silently when zod's automatic validation isn't enough.
- Throw any other error to surface it.
- Return normally to trigger success state.

## What to throw

- Use `new Error(t\`message\`)` for user-facing failures. The message will be localized.
- Use a domain error class (e.g. `class PaymentDeclined extends Error`) when downstream branching needs to distinguish.
- Don't throw strings or non-Error objects — Sentry's grouping is keyed on `Error` instances.

## Background failures

For async fire-and-forget paths (analytics flushes, prefetches), catch and log:

```ts
setPaymentMethods.stripe.fetchClientSecret().catch((e) => {
  Telemetry.captureError(e);
  // do nothing else — user will see the error on the next page when we try again
});
```

Don't let unhandled rejections propagate to the global handler — they're harder to attribute in Sentry.

## Don't

- Don't wrap routine async/await in `try`/`catch` just to capture — route through the layer that's already capturing (`<Form>`, feature-store action, root boundary). For when `try`/`catch` is warranted at all, see `code-style`.
- Don't catch and `console.error` only — the user/operator can't see your console. Either `captureError` (Sentry) or `useError().capture` (Sentry + user-visible) or both.
- Don't swallow errors without telemetry. If a path is genuinely safe to ignore, comment why.
- Don't throw arbitrary strings (`throw "oops"`) — always `new Error(...)`.
- Don't add new top-level `ErrorBoundary`s without a specific reason. The root one is the convention.
- Don't use `Telemetry.captureError` to _replace_ throwing — if the path should abort, throw; if it shouldn't, log.
