import { ComponentProps, JSX } from "solid-js";
import c from "class-c";
import { PropsFor } from "solid-u";

import UObject from "@repo/utils/UObject";

import Card from "../containers/Card";

declare namespace Alert {
  type Type = "error" | "warning" | "info" | "discount";

  type Props = UObject.Override<
    Card.Props,
    {
      type: Type;
      icon?: string;
      children: JSX.Element;
      propsFor?: PropsFor<{
        icon?: ComponentProps<"div">;
      }>;
    }
  >;
}

function Alert({
  type,
  icon,
  outline,
  dugout,
  class: className,
  style,
  children,
  propsFor: _propsFor,
  ...props
}: D<Alert.Props>) {
  const propsFor = PropsFor.createHandler(() => _propsFor);

  const typeColor = () =>
    type === "info" ? "var(--strong)" : `var(--${type})`;
  const dugoutColor = () =>
    type === "info" ? "var(--strong-dugout)" : `var(--${type}-dugout)`;

  return (
    <Card
      {...props}
      outline={!dugout && (outline || outline == null) && typeColor()}
      class={c`row ${className}`}
      style={{
        ...style,
        ...(dugout && {
          background: dugoutColor(),
          color: typeColor(),
        }),
      }}
    >
      <div
        {...propsFor("icon")}
        class={c`icon:small mr-1.5 ${propsFor("icon").class}`}
        style={{ color: typeColor() }}
      >
        {icon ?? Alert.icons[type]}
      </div>
      <div class="expand">{children}</div>
    </Card>
  );
}

Alert.icons = {
  error: "",
  warning: "",
  info: "",
  discount: "",
} satisfies Record<Alert.Type, string>;

export default Alert;
