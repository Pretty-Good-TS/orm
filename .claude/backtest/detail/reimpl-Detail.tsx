import { ComponentProps, JSX } from "solid-js";
import c from "class-c";
import { PropsFor } from "solid-u";

import createPropsProvider from "@repo/utils-solid/createPropsProvider";

import styles from "./Detail.module.scss";

declare namespace Detail {
  type Props = {
    class?: string;
    variant?: "row" | "stacked";
    label: JSX.Element;
    children: JSX.Element;
    propsFor?: PropsFor<{
      label?: ComponentProps<"header">;
      children?: ComponentProps<"div">;
    }>;
  };
}

function Detail(_props: D<Detail.Props>) {
  const {
    class: className,
    variant,
    label,
    children,
    propsFor: _propsFor,
  } = Detail.PropsProvider.useMerge(_props) satisfies D;

  if (!variant)
    throw new Error(
      "Detail: missing `variant` — pass `variant=\"row\"` or `\"stacked\"` directly, or wrap in a `<Detail.PropsProvider variant=...>`."
    );

  const propsFor = PropsFor.createHandler(() => _propsFor);

  return (
    <div class={c(styles)`detail variant:${variant}`.c`${className}`}>
      <header
        {...propsFor("label")}
        class={c(styles)`label`.c`
          ${variant === "stacked" && "text:small"}
          ${propsFor("label").class}
        `}
      >
        {label}
      </header>
      <div
        {...propsFor("children")}
        class={c(styles)`value`.c`${propsFor("children").class}`}
      >
        {children}
      </div>
    </div>
  );
}

Detail.PropsProvider = createPropsProvider<Detail.Props>("Detail");

declare namespace Detail.Layout {
  type Props = {
    class?: string;
    variant: "stacked-grid";
    children: JSX.Element;
  };
}

Detail.Layout = ({
  class: className,
  variant,
  children,
}: D<Detail.Layout.Props>) => (
  <div class={c(styles)`detail-layout layout:${variant}`.c`${className}`}>
    <Detail.PropsProvider variant="stacked">{children}</Detail.PropsProvider>
  </div>
);

export default Detail;
