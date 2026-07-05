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

  const propsFor = PropsFor.createHandler(() => _propsFor);

  if (!variant)
    throw new Error(
      "Detail must be provided a variant either as a prop or through Detail.PropsProvider"
    );

  return (
    <div class={c(styles)`detail variant:${variant}`.c`${className}`}>
      <header
        {...propsFor("label")}
        class={c`${variant === "stacked" && "text:small"} ${
          propsFor("label").class
        }`}
      >
        {label}
      </header>
      <div {...propsFor("children")}>{children}</div>
    </div>
  );
}

Detail.PropsProvider = createPropsProvider<Detail.Props>("Detail");

declare namespace Detail.Layout {
  type Props = ComponentProps<"div"> & {
    class?: string;
    variant: "stacked-grid";
    children: JSX.Element;
  };
}

Detail.Layout = ({
  class: className,
  variant,
  children,
  ...rest
}: D<Detail.Layout.Props>) => {
  return (
    <div
      {...rest}
      class={c(styles)`detail-layout:${variant}`.c`${className}`}
    >
      <Detail.PropsProvider variant="stacked">{children}</Detail.PropsProvider>
    </div>
  );
};

export default Detail;
