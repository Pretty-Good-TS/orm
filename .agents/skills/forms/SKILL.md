---
name: forms
description: Authoring forms with createForm + zod + the Form component — schema, register, handleSubmit, submittable, Form.Submit. Use whenever you build an input form (login, signup, settings change, payment entry, etc.).
---

# Forms

Stack:

- **`createForm`** from `@repo/ui/signals/createForm` — schema-driven form state, validation, registration.
- **`zod`** (from the catalog) — the schema language.
- **`<Form>`** from `@repo/ui/inputs/Form` — wraps `<form>`, plumbs submit state through `<Form.Submit>`.
- **Input components** from `@repo/ui/inputs/*` — `TextInput`, `Checkbox`, `Autocomplete`, etc. They consume the output of `register("fieldName")`.

## Full template

```tsx
import { Show } from "solid-js";
import zod from "zod";

import Trans from "@repo/localization/jsx.macro";
import t from "@repo/localization/string.macro";
import Button from "@repo/ui/buttons/Button";
import LoadableButton from "@repo/ui/buttons/LoadableButton";
import Form from "@repo/ui/inputs/Form";
import TextInput from "@repo/ui/inputs/TextInput";
import ModalHeader from "@repo/ui/overlays/ModalHeader";
import createForm from "@repo/ui/signals/createForm";

import { useUser } from "~/state/features/user";

import { useOverlay } from "..";

export default function ChangeEmail() {
  const overlay = useOverlay(ChangeEmail);
  const [, setUser] = useUser();

  const { register, handleSubmit, submittable } = createForm({
    schema: zod.object({
      email: zod
        .string({ required_error: t`Required` })
        .email(t`Invalid email`),
      password: zod.string({ required_error: t`Required` }),
    }),
  });

  return (
    <Form
      onSubmit={handleSubmit(async (_e, data) => {
        await setUser.updateEmail({
          email: data.email,
          password: data.password,
        });
        LoadableButton.afterSuccess(() => {
          overlay.close(true);
        });
      })}
    >
      <ModalHeader title={t`Change email`} />
      <TextInput label={t`New email`} {...register("email")} class="mb-3" />
      <TextInput
        label={t`Password`}
        type="password"
        {...register("password")}
        class="mb-3"
      />
      <Form.Submit
        as={Button}
        variant="primary-hard"
        size="full-width"
        disabled={!submittable()}
        text={{ pending: t`Saving...`, success: t`Saved` }}
      >
        <Trans>Save</Trans>
      </Form.Submit>
    </Form>
  );
}
```

## createForm

```ts
const { register, handleSubmit, submittable, getFields, ... } = createForm({
  schema: zod.object({ ... }),
  defaultFields: { fieldName: "initial" },   // optional
  autofocus: "email",                         // optional — field name | true | number (index)
});
```

Returns (most-used surface):

- **`register(name, options?)`** — pass the result onto an input via `{...register("name")}`. Wires value, `oninput`, validation, ref tracking. Inputs are auto-discovered (anything containing `input`, `select`, `textarea`).
- **`handleSubmit(fn)`** — returns an `onsubmit` handler. `fn` is `async (event, data) => ...`. `data` is the zod-parsed object. Validation errors are thrown as `createForm.ValidationError` and swallowed by `<Form>`.
- **`submittable()`** — accessor; `true` when all fields are valid. Bind to the submit button's `disabled`.
- **`getFields()`** — accessor returning the current parsed values (use sparingly; usually `data` from `handleSubmit` is what you want).
- **`createForm.ValidationError`** — exception class thrown on submit when zod fails. Don't catch it in your `handleSubmit` body; `<Form>` already handles it.

### Schema patterns

- **Required string**: `zod.string({ required_error: t\`Required\` })`. Without the message, the default zod error surfaces — always provide a translatable message.
- **Optional**: `.optional()` — produces `string | undefined` and skips required-error.
- **Email / regex**: `.email(t\`Invalid email\`)`/`.regex(re, t\`...\`)`.
- **Custom**: `zod.string().refine((v) => v.length >= 8, t\`At least 8 characters\`)`.
- **Defaults**: use `.default(value)` on the field; `createForm` reads zod defaults automatically.

### Conditional fields

Show fields with `<Show when={...}>` based on other field values; `register()` is safe to call inside conditionals — it tears down cleanly when the input unmounts.

```tsx
<Show when={register("country").value === "US"}>
  <TextInput label={t`SSN`} {...register("ssn")} />
</Show>
```

## Form component

```tsx
<Form onSubmit={handleSubmit(async (e, data) => { ... })}>
  {/* inputs */}
  <Form.Submit as={Button} variant="primary-hard" size="full-width" disabled={!submittable()}>
    <Trans>Save</Trans>
  </Form.Submit>
</Form>
```

Behavior `<Form>` adds:

- Calls `e.preventDefault()` and gates re-submission while pending.
- Tracks a `LoadableButton.Status` ("initial" / "pending" / "success") and surfaces it through context to `<Form.Submit>`.
- Catches `createForm.ValidationError` silently (zod errors don't pop a toast).
- Catches other errors and forwards to `useError().capture` (see `error-handling`).
- After a successful submit, holds "success" for `LoadableButton.successDuration` so the button animation plays.

`<Form.Submit>` extends `<LoadableButton>` and pulls its `status` from `<Form>` — you only set `text={{ pending, success }}` and the rest of the LoadableButton props.

## Async submit + post-success actions

For "submit, then navigate / close overlay" use `LoadableButton.afterSuccess` _inside_ `handleSubmit`, after the await:

```ts
await setUser.updateEmail({ ... });
LoadableButton.afterSuccess(() => { overlay.close(true); });
```

Don't call `overlay.close()` directly after `await` — it skips the success animation. `afterSuccess` schedules the callback to run after the button's success state has displayed.

## Working with the autocomplete / external pickers

For fields backed by a Google Maps autocomplete (or similar non-input widgets), use the picker's `createController()` API and check both the form's `submittable()` and the picker's value:

```tsx
const autocomplete = GoogleMapsSolid.Place.createAutocompleteController();

<Form.Submit disabled={!submittable() || !autocomplete.place()}>
  ...
</Form.Submit>;
```

Inside `handleSubmit`, read the picker value directly (it's outside the zod schema).

## Don't

- Don't call `await` on a network request inside `register()` — registration must be synchronous.
- Don't write your own `onSubmit` handler that calls `handleSubmit(...)` manually — let `<Form>` wrap it; you get error capture and submit-state plumbing for free.
- Don't try to disable the submit button by tracking your own "submitting" signal — `<Form>` already prevents re-submission while pending.
- Don't put non-form input components inside `<Form>` if they shouldn't gate submission — they get auto-discovered. Either keep them outside or use `register.custom(...)` for explicit control.
- Don't translate field values; translate field labels and error messages (the macros `t` and `Trans` from `@repo/localization`).
