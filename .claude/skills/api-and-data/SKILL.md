---
name: api-and-data
description: How API calls and data shapes work — @repo/rest, @repo/api origin config, per-module domain models. Use when calling a backend, defining a schema, or handling responses.
---

# API and data

Apps talk to backends over **REST** (`@repo/rest`). Domain types live in each app-module's `models/` directory.

## Origin / environment config — `@repo/api`

`@repo/api` exports `Api.origin` — the base URL for each backend environment. App boot resolves the right origin from `APP_ENV` / `API_ADAPTER`. Don't hard-code origins or read `import.meta.env.API_URL` directly — go through `Api.origin`.

It also exports `PendingMigrationError` for the "this endpoint hasn't migrated yet" case (a pending backend migration).

## REST — `@repo/rest`

`@repo/rest` is how apps call backends. It wraps `ky`. Endpoints are declared per-file as typed shapes — `RestApi.Get<Req, Res>` / `Post<Req, Res>` / `Put` / `Delete` / `Patch` — grouped by domain:

```
packages/rest/src/<client>/api/<endpoint>.ts   // each exports a Get/Post/… type
packages/rest/src/<client>.ts                   // RestApi.create<Schema>(origin, ky) assembles them
```

`RestApi.create<Schema>(baseUrl, ky)` returns a nested proxy client. Call an endpoint by walking the path to it and invoking the HTTP method (uppercase); it resolves to the typed response and **throws on failure**:

```ts
const { items } = await api.items.GET({});
const { transaction } = await api.payments.POST({ amountCents });
```

Request and response keys are converted automatically (camelCase ⇄ snake_case), and response keys ending in `_at` are parsed to `Date`.

## Models

Domain types live in each app-module's `models/` directory, imported as `@app-modules/<module>/models/<Model>` (e.g. `@app-modules/common/models/User`, `@app-modules/payment-methods/models/Transaction`).

Each model is a **type + namespace fusion**: a top-level `type` plus a same-named `namespace` holding its tagged `Id`, sub-types, and pure helpers (formatters, etc.).

```ts
type Transaction = {
  id: Transaction.Id;
  operation: Transaction.Operation;
  amountCents: number;
  transactedAt: Date;
};

namespace Transaction {
  export type Id = Tagged<string, "Transaction">;

  export type Operation = "unknown" | "refund" | "payment";
  export namespace Operation {
    export const format = (operation: Operation | undefined) =>
      operation ? /* … */ : t`None`;
  }
}

export default Transaction;
```

Decode wire responses into these ergonomic shapes at the call boundary — via a namespace helper (e.g. `User.normalize(rawUser)`) — rather than threading raw responses through state.

Look in the relevant app-module's `models/` before defining a new domain type. If it doesn't exist, add it there rather than per-app.

Runtime validation with Zod (and the `UZod` helpers in `@repo/utils/UZod`) lives in the **forms** layer, not in models — see the `forms` skill.

## Telemetry — `@repo/telemetry`

Wraps Sentry. Apps initialize it once via `Telemetry.init(...)` or by importing `USentry`. Don't `import * as Sentry from "@sentry/solid"` directly — go through `@repo/telemetry` so swap-out and tombstone-checking work.

`Tombstone` is the "this error class shouldn't occur after migration X" mechanism. Adding a tombstone is how you mark a known-fixed error path so the next time it appears in Sentry you'll know it regressed.

## Calling APIs from components

- **Don't** call a REST client directly from a component. Wrap the call in a feature-store action (or a `createAsync` resource for genuinely component-local fetches).
- Actions own status handling (success / failure / loading), error capture, and analytics. Components reactively read the resulting accessors.
- **Don't** try-catch _network_ errors at the call site. Let them propagate to the app-level boundary (`ErrorContext` → Sentry).

## Calling APIs from feature-store actions

The action lives in the feature's `wrap.actions({...})` block: call the endpoint, then commit the result via mutations. Define a typical fetch with **method shorthand syntax** — not a `name: () => ...` arrow-property assignment:

```ts
// inside wrap.actions({...}).finalize()
async fetchItems() {
  const { items } = await api.items.GET({});
  mutations.setItems(items.map(Item.normalize));
},
```

See the `state-management` skill for the full `wrap.accessors`/`wrap.mutations`/`wrap.actions` template; this skill just covers the body of the action.

### When to reach for `AsyncFn.deferrable`

`AsyncFn.deferrable` is the **deferred state-commit** pattern. The action returns an _applier_ function (instead of completing its state changes inline). The caller awaits the action to get back the applier, runs whatever the UI needs to do first (a success animation, a transition, a confirmation overlay), and then calls the applier when it's ready for state to commit.

This matters when the state change **triggers something the user shouldn't see immediately** — typically navigation. `setUser.login(...)` is the canonical example: setting `user.authenticated = true` causes the route guard to navigate away from the login page. Without deferral, the success checkmark animation never gets a chance to play. With deferrable, the action completes (network + result handling), the caller plays the animation, then calls the applier — and the navigation happens after the user sees "Welcome!"

The body of a deferrable action returns a function rather than a plain value:

```ts
login: AsyncFn.deferrable(async (credentials: User.Credentials) => {
  const { user } = await api.auth.login.POST(credentials);
  // Don't commit state here. Return a function that the caller invokes when ready.
  return () => {
    batch(() => {
      mutations.update(User.normalize(user));
      setStore("authenticated", true);
    });
  };
}),
```

Deferrable actions are the one exception to the method-shorthand rule above: since the value is the result of calling `AsyncFn.deferrable(...)`, they have to use property-assignment syntax (`login: AsyncFn.deferrable(...)`). Plain actions still use shorthand.

Multiple deferrable actions can compose via `.defer()`: inside one action's body, `await otherAction.defer()` yields the other action's applier, so the calling action can include it in its own batched state commit.

Most actions **don't** need this. Reach for `AsyncFn.deferrable` only when the state change would interrupt a UI moment (animation, transition, hand-off to another overlay) the user needs to perceive. For plain fetches and most user-initiated actions, commit state immediately and let the UI handle pacing via `LoadableButton.afterSuccess` or similar.

### User-initiated actions with analytics

Wrap the call with `attempt` / `success` / `failure` analytics for business events the product cares about (signups, payments, plan changes, etc.). Routine fetches don't carry analytics. Don't reach for `deferrable` here unless multiple call sites genuinely race — the UI usually guards against concurrent calls already.

```ts
// user-clicks-Submit action
async makePayment(amountCents: number) {
  track.payments.makePayment("attempt", { amountCents });
  try {
    const { transaction } = await api.payments.POST({ amountCents });
    mutations.recordTransaction(transaction);
    track.payments.makePayment("success", { amountCents });
  } catch (e) {
    track.payments.makePayment("failure", { amountCents, errors: [(e as Error)?.message] });
    throw e;
  }
},
```

The dedup wiring that makes concurrent callers share one in-flight request is `attachAction(accessorFn, () => actions.fetchItems())` — **at the accessor definition, not here**. See the `state-management` skill for the full `wrap.accessors`/`wrap.mutations`/`wrap.actions` template; this skill just covers the body of the action.

## Don't

- Don't read `import.meta.env.API_URL` (or similar) from arbitrary code — origin selection is centralized in `@repo/api`.
- Don't import `@sentry/*` directly outside `@repo/telemetry`.
- Don't write your own HTTP client wrapper. Use `@repo/rest`.
- Don't return raw wire shapes from a feature accessor when a more ergonomic domain type exists in the app-module's `models/`.
