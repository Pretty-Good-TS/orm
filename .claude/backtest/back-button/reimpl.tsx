import { ComponentProps, JSX } from "solid-js";
import c from "class-c";
import { eventHandler, PropsFor } from "solid-u";

import UObject from "@repo/utils/UObject";

import ContainerButton from "../buttons/ContainerButton";

declare namespace BackButton {
  type Props = UObject.Override<
    ContainerButton.Props,
    {
      class?: string;
    }
  >;
}

function BackButton({ class: className, ...props }: D<BackButton.Props>) {
  return (
    <ContainerButton {...props} class={c`icon:medium fit-content ${className}`}>
      {""}
    </ContainerButton>
  );
}

declare namespace BackButton.WithContent {
  type Props = UObject.Override<
    ComponentProps<"div">,
    {
      onBack: JSX.EventHandler<HTMLDivElement, MouseEvent>;
      propsFor?: PropsFor<{
        button?: BackButton.Props;
      }>;
      children: JSX.Element;
    }
  >;
}

BackButton.WithContent = ({
  onBack,
  propsFor: _propsFor,
  class: className,
  children,
  ...props
}: D<BackButton.WithContent.Props>) => {
  const propsFor = PropsFor.createHandler(() => _propsFor);

  return (
    <div {...props} class={c`row-center ${className}`}>
      <BackButton
        {...propsFor("button")}
        class={c`mr-1 ${propsFor("button").class}`}
        onClick={(e) => {
          onBack(e);
          eventHandler(propsFor("button").onClick)(e);
        }}
      />
      <div>{children}</div>
    </div>
  );
};

export default BackButton;
