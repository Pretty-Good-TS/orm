import { ComponentProps, JSX } from "solid-js";
import c from "class-c";

import UObject from "@repo/utils/UObject";

import styles from "./Button.module.scss";

declare namespace Button {
  type Props = UObject.Override<
    ComponentProps<"button">,
    {
      class?: string;
      variant:
        | "primary-hard"
        | "primary-soft"
        | "secondary"
        | "destructive"
        | "destructive-dugout"
        | "text"
        | "text-primary"
        | "outlined"
        | "dugout";
      size: "small" | "standard" | "large" | "full-width";
      floating?: boolean;
      children: JSX.Element;
    }
  >;
}

function Button({
  variant,
  size,
  floating = false,
  class: className,
  children,
  ...props
}: D<Button.Props>) {
  return (
    <button
      type="button"
      {...props}
      class={c(styles)`
        button
        variant:${variant}
        size:${size}
        ${{ floating }}
        ${className}
      `}
    >
      {children}
    </button>
  );
}

export default Button;
