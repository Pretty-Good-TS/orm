---
name: analytics
description: How to declare and emit analytics events — StructuredEvents schema, `track`, AsyncActions, formatted/actions symbols. Use when adding any new tracked event or action.
---

# Analytics

Events are **declared statically** as a typed tree (`StructuredEvents.Schema`) and emitted via a `track` proxy that mirrors the tree's shape. App modules contribute event sub-trees that get merged into the app's overall schema.

## Where things live

```
apps/<app>/src/analytics/
├── client.ts          # creates the Analytics<...> base and the `track` proxy
├── events.ts          # the app's event schema (merged from appModules + app-local)
├── utils.ts
└── clients/           # adapters (Amplitude, Sentry, Statsig, ...)
```

App modules contribute via:

```
packages/app-modules/<name>/src/analytics/events.ts   # StructuredEvents.Schema export
packages/app-modules/<name>/src/config.ts             # exports it as analyticsEvents
```

## Declaring events

`StructuredEvents.Schema` is a tree of nested objects. Each non-leaf node has a `[formatted]` symbol naming it; each leaf has an `[actions]` symbol typing the per-action payload.

```ts
// packages/app-modules/<name>/src/analytics/events.ts
import { StructuredEvents } from "@repo/utils/Analytics";

import formatted = StructuredEvents.formatted;
import actions = StructuredEvents.actions;

import AsyncActions = StructuredEvents.AsyncActions;

const events = {
  paymentMethod: {
    [formatted]: "Payment Method",
    add: {
      [formatted]: "Add",
      [actions]: {} as AsyncActions<{ provider: "stripe" | "plaid" }>,
    },
    remove: {
      [formatted]: "Remove",
      [actions]: {} as AsyncActions<{}>,
    },
  },
  externalBankAccount: {
    [formatted]: "External Bank Account",
    plaid: {
      [formatted]: "Plaid",
      linkButton: {
        [formatted]: "Link Button",
        [actions]: { click: {} },
      },
    },
  },
} as const satisfies StructuredEvents.Schema;

export default events;
```

Rules:

- The whole tree is `as const satisfies StructuredEvents.Schema` — preserves literal types and validates the shape (see `typescript-conventions` for the `satisfies` pattern).
- `[formatted]` is the display name used by analytics consumers (Amplitude, Sentry). Use Title Case.
- Property keys are camelCase. They become the call-site (`track.paymentMethod.add(...)`).
- `[actions]` lives at leaves. Either:
  - Inline: `[actions]: { click: {}, hover: { item: string } }`.
  - Async shorthand: `[actions]: {} as AsyncActions<{ extraProp: string }>` — gives `attempt`/`success`/`failure` with the supplied props plus per-action defaults (`errors: string[]` on failure, etc.).

### Composing in the app

```ts
// apps/<app>/src/analytics/events.ts
import { StructuredEvents } from "@repo/utils/Analytics";

import formatted = StructuredEvents.formatted;
import actions = StructuredEvents.actions;

import appModules from "~/app-modules";

const events = appModules.analyticsEventsWith({
  page: {
    [formatted]: "Page",
    [actions]: { impression: { initial?: true } },
  },
  // app-specific event branches go here
} as const satisfies StructuredEvents.Schema);

export default events;
```

`appModules.analyticsEventsWith(...)` merges the registry's events with the app-local ones (typed intersection).

## Emitting events

`track` is generated from the schema in `analytics/client.ts`. Call it as `track.<path>.<action>(payload)`:

```ts
import { track } from "~/analytics/client";

track.paymentMethod.add("attempt", { provider: "stripe" });
track.paymentMethod.add("success", { provider: "stripe" });
track.paymentMethod.add("failure", {
  provider: "stripe",
  errors: [err.message],
});

track.page("impression");
track.page("impression", { initial: true });

track.externalBankAccount.plaid.linkButton("click");
```

Notes:

- Leaf node calls take `(actionName, payload?)`. For leaves with one action and empty payload, payload is omitted.
- `AsyncActions<P>` leaves have three actions: `attempt`, `success`, `failure`. `failure` additionally takes `{ errors: string[] }`.
- TypeScript will reject any call that doesn't match the schema — `track.foo.unknown("attempt")` won't compile.

## Conversion events

Conversions are declared separately on the `Analytics` base under the `conversion` key (see `apps/<app>/src/analytics/client.ts`):

```ts
type AnalyticsEvents = {
  conversion: {
    Signup: {};
    "Make Payment": { amountCents: number };
  };
  analytics: StructuredEvents.Flatten<typeof events>;
  other: {};
};
```

Fire with:

```ts
import analytics from "~/analytics/client";
analytics.convert("Signup");
```

Conversion event names are Title Case strings (they map to consumer-side conversion definitions). They're not part of the structured `events` tree.

## What to fire

Track **business events** — things the product cares about because they reflect user intent or state changes worth measuring. Don't track routine plumbing.

| Track                                                       | Don't track                                         |
| ----------------------------------------------------------- | --------------------------------------------------- |
| Signup, login, MFA, SSO                                     | Routine data fetches (`fetchUser`, `fetchAccounts`) |
| Payments, plan changes, autopay toggles, account opens      | Background prefetches and pollers                   |
| Form submissions, identity verification steps, file uploads | Idempotent state syncs                              |
| Page impressions, taps, conversions                         | Cache invalidations                                 |
| User-initiated mutations of any kind                        | Generic read-after-write reconciliation             |

Routine reads — anything whose purpose is just "load the data this screen needs" — don't generate analytics. There's no business event there. Wrap the action with `attempt`/`success`/`failure` only when the action _is_ the business event.

## Where to fire

- **Page impression**: in the route component's `onMount`.
- **User-initiated async action lifecycle**: inside the feature-store action — `attempt` at the top, `success` after the resolved handler, `failure` in the `.catch`. Pair with the action so you don't double-fire from the component. Reach for this shape for signups, payments, settings changes, etc. — not for fetches.
- **Interaction (tap, click)**: in the `onClick` handler.
- **Domain event from state**: subscribe via the feature's `accessors.events()` — see `state-management`.

## Don't

- Don't use raw strings for analytics calls. The proxy-based call (`track.foo.bar("attempt")`) is what gives type safety; bypass it and you'll silently drift.
- Don't add events ad-hoc in components — declare them in the schema first. Discovery (search-for-this-event) and consumer-side mapping both depend on the schema being authoritative.
- Don't translate event names. They are operational identifiers, not user-facing strings.
- Don't fire `failure` without an `errors` array; downstream alerting groups on `errors[0]`.
- Don't put product-specific event names in a `packages/` or `@app-modules/*` file unless the module owns the feature — keep cross-app modules schema-only.
