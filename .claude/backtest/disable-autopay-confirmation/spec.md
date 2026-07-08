# Spec: DisableAutopayConfirmation overlay

## Target path

`/Users/patrickw/Projects/Kikoff/js-monorepo/apps/main/src/overlays/payments/DisableAutopayConfirmation.tsx`

A confirmation overlay shown when a user attempts to turn off autopay on their active credit account. The user can either confirm the disable (which performs the action) or back out.

## Public surface

The overlay takes no props. It is opened by the caller via the app's overlay controller and resolves to a boolean:

- `true` — the user confirmed and the disable action completed successfully.
- `false` — the user dismissed the overlay (clicked the "back out" button, clicked the backdrop, or pressed escape), or never confirmed.

`false` is the _default_ result — if the overlay is dismissed for any reason without the confirm action completing, the resolution must be `false`. The overlay system supports declaring a default result on the component itself for this purpose; use it.

## UI

The overlay's body has three parts in vertical order:

1. **Modal header** with the title: `"Are you sure you want to turn off autopay?"`
2. **Body text**: `"Autopay will help you to avoid late payments."` Rendered at the `--moderate` color, with vertical margin (about 16px above and below).
3. **Action stack**, centered horizontally as a column, with some top margin (about 24px):
   - **Confirm button** — the destructive action.
     - Variant: `destructive`.
     - Size: `large`.
     - Label: `"Disable autopay"`.
     - This is the async/loadable action button. While the action is in flight, the button label switches to `"Disabling autopay..."`. On success, it shows `"Autopay disabled"` briefly before the overlay closes.
   - **Cancel button** — the back-out action.
     - Variant: `secondary`.
     - Size: `large`.
     - Label: `"Keep autopay on"`.
     - Clicking it closes the overlay without performing the disable. The resolution falls back to the default (`false`).

All user-facing strings must be translated via the project's localization macros (the body has a multi-word translatable string and the button labels and modal title are translatable as well).

## Behavior

### Confirm path

When the user clicks the confirm button:

1. Call the action `setCreditLines.updateAutopay(activeCreditAccountId, { enabled: false })`, where:
   - `setCreditLines` comes from `useCreditLines()` (the feature-store setter).
   - `activeCreditAccountId` is `creditLines.activeCa()?.id` (the ID of the user's active credit account; assume it exists when this overlay is open — using `!` to assert non-null is acceptable here).
2. After the action resolves, schedule a close-with-`true` for after the success animation has played (the loadable-button system has a helper for this — it should run _after_ the success state is visible to the user, not immediately on resolve).

### Cancel path

When the user clicks the cancel button, simply close the overlay without supplying a result. The default result handles the rest.

### Dismissal

Backdrop click / escape dismissal is handled by the overlay system; the component doesn't have to do anything special beyond declaring the default result.

## Imports

The following identifiers are available; the project's skills document how to use them:

- `t`, `Trans` — the localization macros.
- `Button`, `LoadableButton` — UI primitives. `LoadableButton` composes with `as={Button}` for its variant styling; it exposes a static `afterSuccess` helper for "run this after the success animation."
- `ModalHeader` — the standard modal-header component with a title prop.
- `useOverlay` — the overlay hook, imported from the app's overlays module (`from ".."` since this file lives at `overlays/payments/DisableAutopayConfirmation.tsx` and the module is `overlays/index.tsx`).
- `useCreditLines` — the credit-lines feature-store hook from `~/state/features/creditLines`. Returns a `[creditLines, setCreditLines]` pair; the setter exposes `updateAutopay(id, options)`.

## Constraints

- Solid component (`.tsx`).
- No internal state beyond what the overlay/button systems manage.
- The component declares its default result as a static on the function itself (the overlay system reads it from there).
