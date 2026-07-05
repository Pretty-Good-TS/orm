---
name: solid-components
description: How to write SolidJS components in this repo — the D<Props> undestructure pattern, namespace-fused props, class-c styling, JSX idioms, control flow. Use any time you author or edit a .tsx component.
---

# Solid components

This monorepo is on **SolidJS** (with Solid Start for SSR apps). Components are functional, props are reactive accessors, and the codebase uses a Babel plugin (`@rock-solid/undestructure`) to make destructuring safe.

## The `D<Props>` pattern (required)

Every Solid component in this repo destructures props inline and types them with `D<Props>`. The `D` type is a no-op identity (`type D<T> = T`) that signals the `@rock-solid/undestructure` Babel plugin to rewrite the destructure into reactive `props.x` accesses at build time. Without `D<>`, destructuring breaks Solid's reactivity.

```tsx
import { ComponentProps, JSX } from "solid-js";
import c from "class-c";

import UObject from "@repo/utils/UObject";

import styles from "./Button.module.scss";

declare namespace Button {
  type Props = UObject.Override<
    ComponentProps<"button">,
    {
      class?: string;
      variant: "primary-hard" | "primary-soft" | "secondary";
      size: "small" | "large" | "standard" | "full-width";
      children: JSX.Element;
    }
  >;
}

function Button({
  variant,
  size,
  class: className,
  children,
  ...props
}: D<Button.Props>) {
  return (
    <button
      type="button"
      {...props}
      class={c(styles)`button variant:${variant} size:${size}`.c`${className}`}
    >
      {children}
    </button>
  );
}

export default Button;
```

The shape to memorize:

1. **`declare namespace ComponentName { type Props = ... }`** above the function. Use `type`, not `interface` — see `typescript-conventions`. For props that wrap a host element, `UObject.Override<ComponentProps<"x">, { ... }>` is the standard composition; for plain prop shapes, `type Props = { ... }`.
2. **`function ComponentName({ ... }: D<ComponentName.Props>)`** — never `const ComponentName = (...) =>`, never `: ComponentName.Props` without `D<>`.
3. **`export default ComponentName`** at the bottom. Named exports are reserved for auxiliary types or sub-components.

Rest spread (`...props`) is fine — pass it onto the underlying element so callers can supply arbitrary host-element attributes.

## Naming

- Component files: **`PascalCase.tsx`** (`Button.tsx`, `LoadableButton.tsx`).
- Component name matches the file name and the namespace name (`Button.tsx` exports `Button` with namespace `Button`).
- Nested sub-components live under the namespace: `declare namespace ContainerButton.If { type Props ... }` and `ContainerButton.If = function ...`.
- Co-located styles: `Button.module.scss` next to `Button.tsx`. Each component owns its own module.

## JSX idioms

- Use the **`class` attribute** (not `className`).
- Use Solid's control-flow components instead of JS expressions for anything reactive:

  ```tsx
  <Show when={user()} fallback={<Spinner />}>
    {(user) => <Profile user={user()} />}
  </Show>

  <For each={items()}>{(item) => <Row item={item} />}</For>

  <Switch fallback={<NotFound />}>
    <Match when={kind() === "a"}>...</Match>
    <Match when={kind() === "b"}>...</Match>
  </Switch>
  ```

  Use `<Index>` instead of `<For>` when items can change in place but the list order is stable (better perf for table rows / inputs).

- Self-close tags with no children: `<Spinner />`.
- Inline arrow event handlers are fine — there's no reference-equality re-render trap to work around.
- `ref={(el) => { ... }}` callbacks for setup logic; `let ref: HTMLDivElement = undefined!` then `ref={ref}` when you just need a handle to the element to use later.

## Reactivity rules of thumb

For which primitive does what (`createMemo` / `createEffect` / `createComputed` / `batch` / `untrack`), see `state-management`. The component-specific rules:

- **Don't destructure inside the function body** unless `D<>`/the plugin handles it. Inside loops, helpers, or hooks, treat props as accessors (`props.x`).
- **Reads of reactive values outside a reactive context fire once.** A `props.x` access in the top-level component body, or a `D<>`-destructured prop accessed at the top level, captures the value as of the initial render only — it does not re-evaluate when the prop changes. To make a check or computation re-run on every change, wrap it in a reactive primitive (`createComputed`, `createEffect`, `createMemo`) or place it inside a JSX expression (which Solid wraps in a reactive context).

  ```tsx
  // Bug — fires once, doesn't re-check if variant later becomes undefined
  function Detail(_props: D<Detail.Props>) {
    const { variant, ... } = Detail.PropsProvider.useMerge(_props) satisfies D;

    if (!variant) throw new Error("Detail: missing variant");
    return <div>...</div>;
  }

  // Correct — reactive; re-throws if variant ever becomes undefined
  function Detail(_props: D<Detail.Props>) {
    const { variant, ... } = Detail.PropsProvider.useMerge(_props) satisfies D;

    createComputed(() => {
      if (!variant) throw new Error("Detail: missing variant");
    });
    return <div>...</div>;
  }
  ```

  This applies to **any guard or invariant check** on a reactive value — prop validations, "either X or Y is required" rules, type-narrowing throws. They go in `createComputed` (synchronous, runs before render — appropriate for guards) or in `createEffect` (runs after render — appropriate for side effects). Don't write the check synchronously in the function body.

## Hooks and contexts

- `createContext()` + a `Provider` are how to share scoped state. Always export a `useFoo()` consumer that calls `useContext` and asserts non-null when the provider is mandatory.
- Prefer `USolid.useContext(Context)` from `@repo/utils-solid/USolid` when you want a consistent error message for missing providers.
- For app-wide reactive state, reach for `@rock-solid/feature-store` (see `state-management` skill) before inventing your own context.

## Body order

Components are read top-down, and that's where the dependency ordering lives. The convention inside a component function is:

1. **Component-bound calls** — anything that ties the component to _itself_ or to its incoming props. `useOverlay(SelfComponent)`, `SelfComponent.PropsProvider.useMerge(_props) satisfies D`, `createRouterLocation("/...")`, prop transforms.
2. **Generic context consumers (no arguments)** — non-UI context hooks that don't take a key. `useOverlaysController()`, `useError()`, `useOrderedRouter()`, `Stripe.useContext()`. UI-specific controllers (autocomplete, payment-method selector, page controller) do **not** go here — they belong with local state in step 5.
3. **Feature-store consumers** — `useUser()`, `useCreditLines()`, `useSubscriptions()`, etc. The reactive data sources.
4. **Derivations of the above** — short accessors that read only from items 1–3. `const dueDate = () => creditLines.activeCa()?.paymentDueAt`.
5. **Local state and UI controllers** — `createSignal`, `createStore`, `createMemo`, `createForm`, `createAsync`, `createId`, plus **UI-domain controllers** like `PaymentMethodSelector.createController(...)`, `GoogleMapsSolid.Place.createAutocompleteController()`, `createPageController()`. Anything that holds component-local state or wires up a UI subsystem.
6. **Derivations of local state** — accessors that read from step 5.
7. **Lifecycle hooks** — `onMount`, `onCleanup`, `createEffect`, `createComputed`. Side effects that react to state established above.
8. **Refs** — `let ref: HTMLDivElement = undefined!`. Place just before the `return` so the binding is adjacent to the JSX setter that populates it; earlier lifecycle hooks capture it by closure (the setter fires before lifecycle runs).
9. **`return ( <JSX /> )`**.

Cluster blank lines between groups, not within.

```tsx
function MakePayment({ account }: D<MakePayment.Props>) {
  // 1. component-bound
  const overlay = useOverlay(MakePayment);

  // 2. generic context (no args)
  const overlays = useOverlaysController();

  // 3. feature stores
  const [creditLines, setCreditLines] = useCreditLines();

  // 4. derivations of feature stores / context
  const dueDate = () => creditLines.activeCa()?.paymentDueAt;

  // 5. local state and UI controllers
  const paymentMethod = PaymentMethodSelector.createController({
    findDefault: (m) => PaymentMethod.hasAffiliation(m, { ...account, usage: "autopay" }),
  });
  const autocomplete = GoogleMapsSolid.Place.createAutocompleteController();
  const [draft, setDraft] = createSignal("");

  // 6. derivations of local state
  const canSubmit = () => !!paymentMethod() && draft().length > 0;

  // 7. lifecycle
  onMount(() => { /* ... */ });

  return (/* JSX with inline event handlers */);
}
```

### Event handlers stay inline

Solid doesn't have React's `useCallback` reference-stability concern, so there's no performance reason to hoist event handlers into named `const fn = () => { ... }` bindings. **Default to inline** handlers in JSX:

```tsx
// Good — inline, type-inferred from the event target
<button
  onClick={(e) => {
    track.tap("Confirm");
    confirm(e.currentTarget.value);
  }}
>
  Confirm
</button>;

// Avoid — hoisted for no reason
const onClick = (e: MouseEvent & { currentTarget: HTMLButtonElement }) => {
  track.tap("Confirm");
  confirm(e.currentTarget.value);
};
<button onClick={onClick}>Confirm</button>;
```

Inline also gives **better type inference** — the event parameter is typed against the specific element automatically, whereas a hoisted handler needs an explicit type annotation. Hoist to a named binding only when (a) the handler is reused across multiple call sites, (b) it's complex enough that inline becomes hard to read, or (c) lifecycle hooks need to reference it. If hoisted, place between local state and lifecycle.

### Exceptions

Small components (under ~10 lines of body) don't need explicit grouping. When two adjacent items don't share dependencies, the order can flex — the rule is about _reading flow_, not strict bucketing.

- Make required props required; optional props default at call-site, not via `defaultProps`.
- Pass `class?: string` through and merge with the component's own classes via `class-c`. Don't accept `style?` unless the component is intentionally style-driven.
- For event handlers, accept `JSX.EventHandler<Element, MouseEvent>`-style types (or just inherit them via `ComponentProps<"button">`).
- `children: JSX.Element` for a single child slot. Use `FlowProps<...>` from `solid-js` if you want the standard `{ children }` shape with additional props.

## Talking to the parent: events and controllers

Pick the **lightest mechanism that works**, escalating only when the lighter one can't express the coordination:

1. **Internal state** — the parent doesn't need to read or drive it; the component owns it.
2. **`value` + `on<Event>`** — one value flows down, one notification flows up. The parent holds the state; the event tells it _what happened_ and it decides what to do.
3. **Controller** — when a single value+event can't express the coordination.

The test for the last step: **an event notifies the parent _what happened_; a controller hands the parent a live handle to the component — to read its state or call its methods.** Reach for a controller when the parent needs to:

- **read the component's live state**, not just be notified of changes — e.g. `disabled={!paymentMethod()}`;
- **imperatively drive** the component — `.next()`, `.goto()`, `.reset()`, `.open()`;
- coordinate a **cluster** of related state + actions that would otherwise sprawl into many synced props and events.

### `set*` is never a prop

Don't pass a signal setter (`setValue`, `setStore`) down as a prop. A setter leaks unrestricted write access into the child and couples it to the parent's state shape; it also reads as "the child reaches up and mutates my state," which inverts the data flow. Cross the boundary with an **event** instead — named `on<Event>`, describing what happened — and let the parent's handler call its own setter. If the child needs richer two-way coordination than an event can carry, use a controller.

```tsx
// Avoid — setter passed down; child can set anything, flow is inverted
<AmountInput value={amount()} setAmount={setAmount} />

// Good — event up; parent owns the setter and decides what to do
<AmountInput value={amount()} onChange={(next) => setAmount(next)} />
```

### Controller shape

A controller is created by a `Component.createController(opts?)` factory the parent calls; the parent holds the instance (reading its state, calling its methods) and passes it as `controller={...}`. The component **defaults to its own `createController()`** when none is passed, so it works uncontrolled too.

```tsx
// Parent owns the controller — reads state and drives the component through it
const paymentMethod = PaymentMethodSelector.createController({ findDefault });
// ...
<PaymentMethodSelector controller={paymentMethod} />
<Button disabled={!paymentMethod()}>Pay</Button>   // reads live state

// Component side: default so it self-manages when uncontrolled
function PaymentMethodSelector({
  controller = PaymentMethodSelector.createController(),
  ...
}: D<...>) { ... }
```

Existing controllers to model after: `createPageController`, `Carousel.createController`, `PaymentMethodSelector.createController`, `GoogleMapsSolid.Place.createAutocompleteController`. `createForm` (see `forms`) is the same idea for form state.

## Component design: branching vs composition

Before writing a prop, decide _which entity is responsible_ for the thing that varies. There are three answers, and each has a different shape.

### 1. The component owns the variation → variant or flag

When the component itself implements the behavioral difference (different styles, different render structure, different event handling), encode it as a prop on the component. Two flavors:

- **Variant**: a union literal when the choices are _mutually exclusive_.
- **Flag**: a boolean when the dimension is _additive and orthogonal_ to other props.

```tsx
declare namespace Button {
  type Props = UObject.Override<
    ComponentProps<"button">,
    {
      variant: "primary-hard" | "primary-soft" | "secondary" | "destructive"; // mutually exclusive
      size: "small" | "standard" | "large" | "full-width"; // mutually exclusive
      floating?: boolean; // orthogonal flag
    }
  >;
}
```

**Invalid states must be unrepresentable** (see `design-principles`). Use one union prop, not multiple booleans, when the cases are mutually exclusive. `variant: "primary" | "secondary"` is correct; `{ primary?: boolean; secondary?: boolean }` is wrong because both can be `true` at once. Same for status types (`type: "error" | "warning" | "info"`) — don't expose them as parallel booleans.

A variant is also right when the cases need _different required peer props_. Use a discriminated union:

```ts
type Props =
  | { kind: "link"; href: string }
  | { kind: "button"; onClick: () => void };
```

### 2. The component is a layout/template → slots, not branches

When the component's job is to lay out content but it shouldn't decide _what_ content goes in each region, expose **slots** (JSX-typed props) and let the parent fill them. Layout primitives like `PageLayout`, `ListTile`, `Detail`, `Card`, and `Alert` use this shape.

```tsx
declare namespace PageLayout {
  type Props = {
    title?: JSX.Element;
    subtitle?: JSX.Element;
    trailing?: JSX.Element;
    hero?: JSX.Element;
    back?: boolean;
    children: JSX.Element;
  };
}
```

Each slot is one hole the parent passes content through. The template owns spacing, alignment, type styles for the region; the parent owns the actual content. If you find yourself adding a `titleKind: "warning" | "info"` to a layout component, the layout shouldn't own that — let the parent pass `<Alert>` (or whatever) into the slot.

Heuristic: if a prop's value isn't going to be rendered _in this component's structure-specific way_ (color, sizing, position), it's probably content — make it a slot.

### 3. The component shouldn't own the content, but common configurations recur → presets

When the parent should own content/configuration in general, but some configurations are recurrent and specific to _this_ component, expose them as **`Component.Preset` sub-components** that wrap the base with default props baked in:

```tsx
function Spinner(...) { ... }
Spinner.Common = (props: Spinner.Common.Props) =>
  <Spinner center size="24px" {...props} />;
export default Spinner;

// In the same file:
Link.External = (props: Link.External.Props) =>
  <Link target="_blank" rel="noopener noreferrer" {...props} />;
```

A preset is **same conceptual role as the base, with defaults pre-applied**. It's not a variant (no behavioral switch in the base) and not a different component (no different render structure or input shape).

Reach for a preset when:

- The configuration recurs in 3+ places.
- It's specific to _this_ component (not general enough to live as its own primitive).
- Naming the configuration (`Spinner.Common`) reads cleaner than re-typing the props each time.

### Decision tree

```
Is the variation behavioral / visual, and the component implements it?
  ├─ Yes — mutually exclusive cases    → variant union literal
  └─ Yes — additive boolean dimension  → flag prop
Are you laying out content owned by someone else?
  └─ Yes                               → slots (JSX.Element props)
Is the content owned by callers, but a few configurations recur?
  └─ Yes                               → Component.Preset sub-components
```

When you can't decide, default to slots — they push complexity to the caller, which is reversible. Variants and presets are easier to add later than to remove.

## Related component extensions

Separate from how a component handles _its own_ variation, components often expose **namespaced extensions** that compose with the base. These all share the `Component.X` shape but have different roles. They are not presets — pick the one that names what the extension actually does.

### Child component

A different component that **lives inside the base** as content. Owns a render role within the base's structure.

```tsx
<Card>
  <Card.Item href="/foo">First</Card.Item>
  <Card.Item href="/bar">Second</Card.Item>
</Card>

<Form onSubmit={...}>
  <TextInput {...register("email")} />
  <Form.Submit>Save</Form.Submit>
</Form>
```

Examples: `Card.Item`, `Form.Submit`, `TextInput.Action`, `StepCounter.Step`, `Timeline.Event`.

Use when the base needs a specific kind of inner content with its own props/behavior. The child is meaningful only inside the base and may consume the base's context.

### Associated wrapper / parent component

A component that **wraps one or more instances of the base** and configures or arranges them.

```tsx
<Detail.Layout variant="stacked-grid">
  <Detail label="A">1</Detail>
  <Detail label="B">2</Detail>
</Detail.Layout>

<ListTile.PropsProvider align="center">
  <ListTile title={t`Foo`} />
  <ListTile title={t`Bar`} />
</ListTile.PropsProvider>
```

Examples: `Detail.Layout` (grid wrapping `Detail`s), `Detail.PropsProvider` / `ListTile.PropsProvider` (cascade defaults — see "Sub-components and prop providers" below), `Constraints.Escape` and `Card.EscapePadding` (companions that opt out of the base's layout constraint).

Use when behavior or layout _across multiple base instances_ needs to be defined in one place.

### Specialized wrapper

A separate component that **takes a different input shape** but produces output equivalent to the base.

```tsx
<Link.Phone phone="555-1234" />        // produces <Link href="tel:5551234">
<Link.Email email="x@y.com" />          // produces <Link href="mailto:x@y.com">
<Checkbox.WithLabel label="I agree">
  ...
</Checkbox.WithLabel>
```

Examples: `Link.Phone`, `Link.Email`, `Checkbox.WithLabel`, `Spinner.Common.WithMessage`.

Use when a caller-friendly input (`phone`, `email`, `label + input`) needs to be transformed into the base's shape — and inlining that transformation at every call site would be awkward. Distinct from a preset: a preset takes the same props as the base, a specialized wrapper takes different props.

### Conditional wrapper

Renders children unwrapped or wrapped by the base depending on a condition.

```tsx
<Link.If when={isActionable()} href="/foo">
  {content}
</Link.If>
// → if when: <Link href="/foo">{content}</Link>
// → else:    {content}
```

Examples: `Link.If`, `ContainerButton.If`.

Use when the same children sometimes need the base's wrapping and sometimes don't, and inlining the `<Show>`/`<Switch>` at the call site would be noisy.

### Provider

A context provider for state or default props consumed by the base inside its subtree.

```tsx
<Logo.Provider partner="acme">
  {/* descendant <Logo>s pick up the partner */}
</Logo.Provider>

<Detail.PropsProvider variant="row">
  <Detail label="A">1</Detail>
  <Detail label="B">2</Detail>
</Detail.PropsProvider>
```

Examples: `Logo.Provider`, `<Base>.PropsProvider` (created via `createPropsProvider`).

Use for state or defaults that should propagate to all `<Base>` descendants without threading props.

## Sub-components and prop providers

When a component has variants or sub-pieces, hang them off the main function:

```tsx
declare namespace Detail.Layout {
  type Props = ComponentProps<"div"> & {
    variant: "stacked-grid";
    children: JSX.Element;
  };
}

Detail.Layout = ({
  variant,
  class: className,
  children,
  ...props
}: D<Detail.Layout.Props>) => {
  return (
    <div
      class={c`${styles[`detail-layout:${variant}`]} ${className}`}
      {...props}
    >
      {children}
    </div>
  );
};
```

Sub-components share the parent's namespace (`Detail.Layout`) for discoverability. The arrow form is acceptable for sub-components since the parent file is named after the namespace; the parent `function Detail(...)` form stays.

For **default props that propagate to all descendants**, use `createPropsProvider`:

```tsx
import createPropsProvider from "@repo/utils-solid/createPropsProvider";

Detail.PropsProvider = createPropsProvider<Detail.Props>("Detail");

// Inside the component, merge with provider values:
function Detail(_props: D<Detail.Props>) {
  const { variant, label, children, ... } = Detail.PropsProvider.useMerge(_props) satisfies D;
  // ...
}

// At a call site, set defaults for a subtree:
<Detail.PropsProvider variant="row">
  <Detail label={t`Foo`}>1</Detail>
  <Detail label={t`Bar`}>2</Detail>
</Detail.PropsProvider>
```

Note the `_props` underscore prefix and `satisfies D` — these signal to the destructure plugin that the destructure happens _after_ the merge call, so the merged object is what gets undestructured.

### Prefer PropsProvider + siblings over `<For each={items}>`

When you have a small static list of items that share most props and differ only in one or two fields, **render them as sibling JSX children under a `PropsProvider`** rather than mapping over a data array:

```tsx
// Good — shared props on the provider; each child has only its unique content
<ListTile.PropsProvider
  align="center"
  leading={""}
  propsFor={{ leading: { class: "text:heading-4 color:primary" } }}
>
  <ListTile
    title={t`No credit check to apply, no annual fee, and 0% interest*`}
  />
  <ListTile title={t`Get paid 2 days early*`} />
  <ListTile title={t`Up to $200 overdraft protection*`} />
  <ListTile title={t`Earn up to 5% cash back with participating merchants*`} />
  <ListTile title={t`Build credit at 3 credit bureaus*`} />
</ListTile.PropsProvider>;

// Avoid — invents a one-off item type, hides translation strings inside data
const items = [
  { title: t`No credit check...` },
  { title: t`Get paid 2 days early*` },
  /* ... */
];
<For each={items}>
  {(item) => <ListTile align="center" leading={""} {...item} />}
</For>;
```

The sibling form is preferred because:

- Cross-cutting defaults (`align`, `leading`, `propsFor.leading`) declare once, not per item.
- Each child reads as "the unique thing about this item" — usually a single `title={t\`...\`}`.
- Translation strings stay in source as direct `t\`...\`` calls, so they extract cleanly.
- Adding/removing/reordering an item is a one-line JSX edit, no data-shape ceremony.
- No need to invent a `type Item = { ... }` used in exactly one place.

Reach for `<For each={...}>` (or `<Index>`) when the list is **dynamic** (comes from state/API), or when items have rich per-item logic (different components per kind, computed values, indices used in handlers). Static content lists belong in JSX.

## Lazy/async children

For data fetched at render time, use `<Async>` (from `@repo/ui/flow/Async`) or `createAsync()` (from `@repo/signals/createAsync`):

```tsx
<Async fn={() => fetchSomething()}>
  {(value) => <Show when={value}>{...}</Show>}
</Async>

// or
const data = createAsync(() => fetchSomething(), undefined);
<Show when={data()} fallback={<Spinner />}>
  {(value) => <Detail label={t`X`}>{value().name}</Detail>}
</Show>
```

`<Show>` with a function child (`{(value) => ...}`) re-runs the child only when `value()` becomes truthy and passes a narrowed accessor.

## Class names with class-c

Two interpolation modes are used together in real components. Memorize this shape:

```tsx
<button
  class={c(styles)`
    button
    ${{ floating }}
    variant:${variant}
    size:${size}
  `.c`
    ${size === "small" && "text:small"}
    text:+
    ${className}
  `}
>
```

- `c(styles)\`...\`` opens a **module-scoped context**. Every class inside the template — bare names, prefix-templated names (`variant:${variant}`), object-shorthand toggles (`${{ floating }}`), function-returned strings — is resolved through `styles`. Anything not present in `styles` is silently dropped.
- `.c\`...\`` opens a **new unscoped context** chained onto the previous one. Use it for global utility classes (`text:small`, `row-center`) and for **forwarded `className`\*\* from props.
- `${{ floating }}` — toggle a class by truthiness of the value.
- `${expression}` returning a falsy value is dropped.

`${className}` must never appear inside a `c(styles)\`...\``scoped context — the forwarded class isn't in`styles`and would be dropped. It always lives in a`.c\`...\`` chain.

See `styling` for the full styling system, scoping rules, and where the design-system tokens live. See `utility-classes` for the global class tokens (`text:`, `color:`, `p-`, `row`, etc.).

## Icons

Icons are PUA characters in a custom font and are **invisible in plain-text views**. When editing JSX that contains an icon, preserve the apparent emptiness between tags. See `icons` for the full system and escape-sequence rules.

## Picking a primitive

Before writing a component from scratch, check `ui-primitives` for the closest existing one (`Button`, `Card`, `Detail`, `ListTile`, `Alert`, `Spinner`, ...). Compose existing primitives rather than authoring new ones unless you're building a genuine new primitive shared across apps.

## Don't

- Don't write `const MyComp = (props: D<Props>) => ...` — use a `function` declaration so the plugin's AST match is reliable.
- Don't use `splitProps` instead of `D<>`. The plugin is the convention; `splitProps` is a Solid escape hatch this repo doesn't reach for.
- Don't create a barrel index in component folders unless callers actually need it; deep-imports work via the `./*` exports glob.
- Don't wrap callbacks for "stability" — `createMemo` is for derived _values_, not for memoizing function references.
- Don't reach for an effect when a memo would do (derived state goes in `createMemo` — see `state-management`).
- Don't pass a `set*` setter as a prop — emit an `on<Event>` event, or use a controller for richer coordination.
- Don't reach for a controller when a `value` + `on<Event>` pair suffices — use one only when the parent must read the component's live state or drive it imperatively.
