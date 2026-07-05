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

function ChangeEmail() {
  const overlay = useOverlay(ChangeEmail);

  const [, setUser] = useUser();

  const { register, handleSubmit, submittable } = createForm({
    schema: zod
      .object({
        email: zod
          .string({ required_error: t`Required` })
          .email(t`Invalid email`),
        confirmEmail: zod.string({ required_error: t`Required` }),
        password: zod.string({ required_error: t`Required` }),
      })
      .refine((data) => data.confirmEmail === data.email, {
        message: t`Emails do not match`,
        path: ["confirmEmail"],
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
          overlay.close();
        });
      })}
    >
      <ModalHeader title={t`Change Email`} />
      <TextInput
        label={t`New Email`}
        type="email"
        autocomplete="email"
        {...register("email")}
        class="mb-1"
      />
      <TextInput
        label={t`Confirm Email`}
        type="email"
        autocomplete="email"
        {...register("confirmEmail")}
        class="mb-1"
      />
      <div class="text:heading-4++ mt-4 mb-2">
        <Trans>Verify it's you</Trans>
      </div>
      <TextInput
        label={t`Password`}
        type="password"
        autocomplete="current-password"
        {...register("password")}
        class="mb-1"
      />
      <Form.Submit
        as={Button}
        variant="primary-hard"
        size="full-width"
        disabled={!submittable()}
      >
        <Trans>Change email</Trans>
      </Form.Submit>
    </Form>
  );
}

export default ChangeEmail;
