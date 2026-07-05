# Spec: ChangeEmail — change-email confirmation overlay

## Target path

`/Users/patrickw/Projects/Kikoff/js-monorepo/apps/main/src/overlays/account/ChangeEmail.tsx`

An overlay shown from account settings when the user wants to change the email address on their account. It's a confirmation-style flow: the user enters a new email, confirms it, re-enters their password, and submits. On success the overlay closes; the account-update happens via a feature-store action.

## Public surface

The overlay takes no props. It is opened by the caller via the app's overlay controller. It does not resolve to a useful value (callers do not branch on the result); a simple close on success and an implicit close on cancel/dismiss is sufficient.

## UI

Top to bottom inside the overlay body:

1. **Modal header** with title: `"Change Email"`.
2. **New-email input** — labeled `"New Email"`, type `email`, autocomplete `email`.
3. **Confirm-email input** — labeled `"Confirm Email"`, type `email`, autocomplete `email`.
4. **Section header** — text content: `"Verify it's you"`. Styled at the project's heading-4 typography variant, **bold** (use the project's typography utilities, not raw font weight). Spacing: ~32px above (separator before the password section) and ~16px below.
5. **Password input** — labeled `"Password"`, autocomplete `current-password`. (The component supports password type via its native passthrough; pick the right type for a password field.)
6. **Submit button** — labeled `"Change email"`. Variant `primary-hard`, size `full-width`. Disabled until the form is submittable.

Small vertical spacing (~8px below) between adjacent inputs.

All visible strings must be translated via the project's localization macros.

## Form

The form has three fields. Use the project's form-building primitives to define a schema, register fields to inputs, and gate the submit button on a `submittable` accessor.

### Field rules

- **email**: required (error message `"Required"`), must be a valid email format (error message `"Invalid email"`).
- **confirmEmail**: required (error message `"Required"`).
- **password**: required (error message `"Required"`).

### Cross-field rule

`confirmEmail` must equal `email`. If they don't match, surface the error on the `confirmEmail` field (so the error appears under the second input, not the first) with message `"Emails do not match"`.

## Behavior

On submit (after schema validation passes):

1. Call `setUser.updateEmail({ email, password })`, where `setUser` is the setter from `useUser()`. (The action takes the new email and the current password; it does not need `confirmEmail` — that field exists only to validate the user typed the email correctly.)
2. After the action resolves successfully, schedule a close-after-success-animation (the same post-success-animation helper used in other confirmation overlays).

If submission fails (the action throws), the form's wrapper handles error capture — the component doesn't need explicit try/catch.

The cancel/dismiss path is handled by the overlay system; nothing extra needed.

## Imports

Identifiers available to import (the project's skills document how to use them):

- `t`, `Trans` — localization macros.
- `Button`, `LoadableButton` — UI primitives.
- `Form`, `TextInput` — form primitives. `Form` wraps `<form>` and handles submit state; `Form.Submit` is the submit button.
- `ModalHeader` — overlay header with title prop.
- `createForm` — the form-state builder. Pair with `zod` for the schema.
- `useOverlay` — the overlay hook (imported from the app's overlays module, `from ".."`).
- `useUser` — feature-store hook from `~/state/features/user`. The setter exposes `updateEmail({ email, password })`.

## Constraints

- Solid component (`.tsx`).
- No `defaultResult` on the component — callers don't branch on the result.
- Don't write a `try/catch` in the submit handler — `<Form>` captures and forwards errors itself.
- The schema's `.refine` (or whichever cross-field-validation mechanism the form library uses) must put the error on the `confirmEmail` path so it renders under that input.
