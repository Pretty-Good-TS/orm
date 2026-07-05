import Trans from "@repo/localization/jsx.macro";
import t from "@repo/localization/string.macro";
import Button from "@repo/ui/buttons/Button";
import LoadableButton from "@repo/ui/buttons/LoadableButton";
import ModalHeader from "@repo/ui/overlays/ModalHeader";

import { useCreditLines } from "~/state/features/creditLines";

import { useOverlay } from "..";

declare namespace DisableAutopayConfirmation {
  type Props = {};
}

function DisableAutopayConfirmation({}: D<DisableAutopayConfirmation.Props>) {
  const overlay = useOverlay(DisableAutopayConfirmation);

  const [creditLines, setCreditLines] = useCreditLines();

  return (
    <div>
      <ModalHeader title={t`Are you sure you want to turn off autopay?`} />
      <div class="color:moderate my-2">
        <Trans>Autopay will help you to avoid late payments.</Trans>
      </div>
      <div class="column-center mt-3">
        <LoadableButton
          as={Button}
          variant="destructive"
          size="large"
          onClick={async () => {
            await setCreditLines.updateAutopay(creditLines.activeCa()?.id!, {
              enabled: false,
            });
            LoadableButton.afterSuccess(() => {
              overlay.close(true);
            });
          }}
          text={{
            pending: t`Disabling autopay...`,
            success: t`Autopay disabled`,
          }}
        >
          <Trans>Disable autopay</Trans>
        </LoadableButton>
        <Button
          variant="secondary"
          size="large"
          onClick={() => overlay.close()}
        >
          <Trans>Keep autopay on</Trans>
        </Button>
      </div>
    </div>
  );
}

DisableAutopayConfirmation.defaultResult = false;

export default DisableAutopayConfirmation;
