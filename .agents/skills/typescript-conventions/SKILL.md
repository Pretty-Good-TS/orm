---
name: typescript-conventions
description: TypeScript type-system conventions for this monorepo — type vs interface, namespace+value fusion, satisfies, co-locating types with values, generics, casts, strict-null, Chainable typed-utility design, import style, file extensions. Use when writing types or typed APIs in .ts/.tsx/.mts. For language-level style (comments, immutability, iteration, callbacks) see code-style.
---

# TypeScript conventions

Type-system usage. For language-level style independent of types (comments, immutability, iteration, callbacks, async) see `code-style`.

## File extensions

Use **`.ts`** for non-JSX modules and **`.tsx`** for any file that contains JSX. New code should be plain `.ts`/`.tsx` even though many older packages use `.mts` — don't convert old `.mts` files unless you're rewriting them, but don't introduce new `.mts` files either.

When importing across older `.mts` packages, use the source extension that exists on disk (the import resolver follows `package.json` `exports`, so consumer code usually doesn't need to think about it — only internal cross-file imports in a package do).

## Strictness

Every package inherits `@repo/typescript-config/base.json`, which sets:

- `strict: true`
- `noUncheckedIndexedAccess: true` — `arr[0]` is `T | undefined`. Don't paper over with `!` unless you've proven the access is safe.
- `isolatedModules: true`
- `moduleDetection: "force"`
- `esModuleInterop: true`

Reach for `unknown` and narrow, or write a precise generic, instead of `any`. If you genuinely need `any`, scope it tightly (one line, one cast) and add a comment explaining why.

## Precise typing: narrow, don't assert

Treat the type system as an ally to invest in, not an adversary to override. When the compiler complains, the goal is to _prove_ the fact it's missing — through inference and narrowing — not to silence it with `!` / `as` / `any`. An assertion is a small lie: it quiets the checker at one spot but leaves the type wrong everywhere downstream. A narrowing keeps the type honest, so every later line benefits.

`noUncheckedIndexedAccess` makes indexed access `T | undefined`. Don't paper over it with `!` — narrow with a type-predicate helper, after which the access is plain `T`:

```ts
// Avoid — assertion; the compiler is just told to trust you
if (array.length > 0) doThing(array[0]!);

// Good — a type predicate proves the array is non-empty, so array[0] is T
if (UArray.hasLengthOf.atLeast(array, 1)) doThing(array[0]);
```

The repo's utilities are written as precise predicates/narrowers for exactly this — reach for them instead of asserting:

- `UArray.hasLengthOf(arr, n)` / `.atLeast(arr, n)` — narrows to a fixed/min-length tuple, so positional access is defined. `withLengthOf` returns the narrowed array or `null`; `assertLengthOf` throws and returns it narrowed.
- `UArray.includesLiteral(list, x)` — narrows `x` to a member of `list`.
- `UBoolean.isTruthy` — narrows out falsy (`xs.filter(UBoolean.isTruthy)` drops `null`/`undefined` from the element type).
- `UNullable` predicates for null/undefined narrowing.

When _you_ write a helper that conditionally guarantees something about its input, give it a type predicate (`x is T`) so callers narrow rather than assert at every call site. Reserve `!` / `as` for the genuine case where you've established the invariant elsewhere and no narrowing can express it (see "Casts and assertions").

Writing a precise predicate is more work in the helper so every call site is simpler and safer — an instance of _push complexity into the abstraction_ (see `design-principles`).

## Namespace + value/type fusion

**Fuse a namespace of types with a default export of the corresponding values**:

```ts
// packages/utils/src/UArray.mts
namespace UArray {
  export type Maybe<T> = T | readonly T[];

  export const ensure = <T,>(arr: T) =>
    (Array.isArray(arr) ? arr : [arr]) as T extends readonly any[] ? T : T[];

  export type Map<A extends readonly any[], R> = /* ... */;
  export const map = <const A extends readonly any[], R>(arr: A, fn: ...) => /* ... */;
}

export default UArray;
```

Call sites read naturally:

```ts
import UArray from "@repo/utils/UArray";

UArray.ensure(x); // value
type Foo = UArray.Map<T, U>; // type
```

Use it for any utility "module" that exposes a related cluster of functions and types. The same shape is used by `UObject`, `UString`, `UFunction`, `Codec`, `Chainable`, etc. For components, fuse a `declare namespace` for the type surface with the function (see `solid-components`).

### Namespace functions operate on their subject

A function in a namespace generally takes **the thing the namespace is about as its first argument**, then options/selectors after. `UArray.sum(arr, (i) => i.amount)`, `UArray.dedupeBy(arr, select)`, `UObject.omit(obj, keys)`, `UString.trim(str)` — array helpers take the array first, object helpers take the object first, string helpers take the string first. When you reach for a namespace function, expect the subject-first shape; when you author one, follow it.

```ts
// Good — subject first, then selector
UArray.sum(items, (i) => i.amount);

// Avoid — pre-transforming so the function takes a derived array
UArray.sum(items.map((i) => i.amount)); // not the signature; sum takes (arr, select)
```

Exceptions, in rough order of how often they apply:

- **Construction prefixes** (`from`, `of`, `create`) take the _source_ to build from, not a subject of the namespace's type: `Range.fromBounds(bounds)`, `Address.from(parts)`, `Comparator.from(...)`. The result, not an argument, is the namespace's type.
- **Genuinely subject-less helpers** — a factory or constant that doesn't operate on an existing instance.
- Other cases exist; if a function has a strong reason to deviate, the reason should be evident from its name or the surrounding cluster.

The practical payoff: you can usually guess a namespace function's signature from the namespace and the verb, and you'll author consistent ones — but **still verify the actual signature before relying on it** (see the API list in `utilities-reference`).

## ID types are tagged

An entity's identifier type is always a **tagged (branded) type**, never bare `string`/`number`. Use `Tagged<string, "Name">` from `@repo/utils/Tagged`, with the tag set to the entity's qualified name:

```ts
namespace User {
  export type Id = Tagged<string, "User">;
}

namespace PlaidItem {
  export type Id = Tagged<string, "PlaidItem">;
  export namespace Institution {
    export type Id = Tagged<string, "PlaidItem.Institution">; // nested entity → qualified tag
  }
}

// Avoid — bare string lets any id flow into any id slot
type Id = string;
```

The point is that a `User.Id` and a `Transaction.Id` are not interchangeable: passing one where the other is expected is a compile error, even though both are strings at runtime. The tag string must be unique per entity — qualify it for nested entities (`"PlaidItem.Institution"`). Construct an `Id` from an external value with a normalizer/cast at the boundary (e.g. `Transaction.idFrom(raw)`), not by sprinkling `as` at use sites.

(Some older models use `string & {}` or template-literal ids; the tagged form is the convention for new code.)

## Union types derived from a list

When a union type has a known, enumerable set of members, define the **runtime list once** and derive the type from it — and put that list at `<Type>.list`, nested under the type's own (merged) namespace, not as a sibling const.

```ts
// Good — list is the single source of truth, type derives from it,
// and the runtime values live at Tier.list for iteration/validation.
namespace Subscription {
  export type Tier = (typeof Tier.list)[number];
  export namespace Tier {
    export const list = ["basic", "premium", "ultimate"] as const;
  }
}

// Top-level type works the same way (type + namespace merge):
type Country = (typeof Country.list)[number];
namespace Country {
  export const list = ["US", "CA"] as const;
}

// Avoid — list as a same-level sibling of the type; the two drift apart
// and call sites don't find the values under the type's name.
const tierList = ["basic", "premium", "ultimate"] as const;
type Tier = (typeof tierList)[number];
```

This gives one source of truth (edit the list, the union follows), a runtime array for iteration and validation (`UArray.includesLiteral(Tier.list, x)`, `Tier.list.map(...)`), and a predictable location — anyone with the type `Tier` finds its values at `Tier.list`. The `as const` is required for the literal types to flow through.

## Derive types from their source — make them automatic

When a set of values already lives somewhere — a generated schema, a globbed map, a declared list — **derive the type from that source** with `typeof` / `keyof` / indexed access. Never hand-maintain a parallel union or string-literal type that restates values defined elsewhere: the manual copy drifts the moment the source grows, and nothing flags the gap.

```ts
// Good — the openable overlays are exactly the keys of the overlay map
export type OverlayKey = keyof typeof overlayMap;

// Avoid — a hand-kept union that silently goes stale when an overlay is added
type OverlayKey = "payments/MakePayment" | "account/ChangeEmail" | /* …forever */;
```

This is why several growing surfaces are typed automatically off their definitions — follow the same instinct anywhere a set can grow:

- **Openable overlays** are `keyof typeof overlayMap` (the glob) — see `routes-and-overlays`.
- **Analytics calls** are generated from the `StructuredEvents.Schema` tree, so `track.x.y(...)` type-checks only for declared events — see `analytics`.
- **List-derived unions** live at `Type.list`, type = `(typeof Type.list)[number]` — see above.

If you're about to type out values by hand that are already defined somewhere, stop and derive them instead. This is the type-level face of _single source of truth_ (see `design-principles`).

## Type vs interface

**`type` is the default.** Use `type` for props, unions, intersections, mapped/conditional types, function signatures, and any other shape alias.

**`interface` is reserved for global / module augmentation:**

```ts
declare global {
  interface ObjectConstructor {
    fromEntries<K extends string, V>(entries: Iterable<[K, V]>): Record<K, V>;
  }
}
```

Some older components still use `interface Props extends ComponentProps<"button">`. Don't expand that pattern in new code — use `type Props = UObject.Override<ComponentProps<"button">, { ... }>` (or plain intersection / `Omit` composition) instead:

```ts
declare namespace Card {
  type Props = UObject.Override<
    ComponentProps<"div">,
    {
      class?: string;
      raised?: boolean;
      children: JSX.Element;
    }
  >;
}
```

`UObject.Override<Base, Patch>` takes a host-element prop shape and overrides / adds fields (the `Omit`-then-intersect dance). Use it wherever you'd otherwise reach for `extends ComponentProps<...>`.

When extending an existing namespace's props (sub-component, variant), plain `&` intersection on a `type` alias is the convention — not `interface ... extends ...`:

```ts
declare namespace TextInput.Action {
  type Props = ContainerButton.Props & {};
}

declare namespace Checkbox.WithLabel {
  type Props = Checkbox.Props & { error?: Input.Error };
}
```

Don't refactor existing `interface Props` in a file you're not otherwise modifying; just don't introduce new ones.

## `satisfies`

Use `satisfies` when an object literal needs to conform to a contract but you also want the inferred narrow type:

```ts
export default {
  analyticsEvents: events,
  overlayMap,
} satisfies AppModule.Config;
```

Don't write `: AppModule.Config = { ... }` (it widens) when `satisfies` is what you want.

## Co-locate types with values

**Define a shape once.** When a value's type doesn't need to be exported or reused, attach the type to the value at the value's site — an inline `as` on a field, an `as` on a default, or `satisfies` on the whole object — rather than declaring a separate `type` alias that the value then implements. Re-stating the shape in a separate annotation forces every change to touch two places and obscures which is authoritative.

```ts
// Good — shape defined once; types attached inline where they can't be inferred
const initialState = {
  authenticated: null as boolean | null,
  status: null as User.Status | null,
  items: null as Item[] | null,
  count: 0,
  loaded: false,
};

// Good — destructure defaults carry the type
Chainable.wrapFactory(
  ({ exclude = [] as string[], side = "both" as "start" | "end" | "both" }) =>
    (str: string) => /* ... */
);

// Good — `satisfies` attaches the contract without widening the inferred type
export default { analyticsEvents: events, overlayMap } satisfies AppModule.Config;

// Avoid — shape defined twice
type InitialState = { authenticated: boolean | null; status: User.Status | null; count: number };
const initialState: InitialState = { authenticated: null, status: null, count: 0 };
```

Tools, in order of preference:

1. **Plain inference** — primitives and well-typed values need no annotation (`count: 0` is `number`).
2. **Inline `as` on a single field** — when one field needs a wider/different type than the literal implies (`null as Item[] | null`).
3. **`satisfies` on the whole object** — when the value should conform to an existing contract and you want the precise inferred type back.
4. **Separate `type` + `: T = ...`** — only when the type is genuinely reused or exported.

This applies to **destructure defaults** in function parameters too — don't re-type the destructure when the defaults already inform the type (see the [Chainable section](#api-design-chainable-over-options)).

## Strict null

- Optional properties use `?`, not `| undefined`, when defining shapes.
- For function params, default values are preferred over `| undefined` unions where it reads naturally.
- `??` and `?.` are preferred to `||` and manual guards.

## `import type`

This repo does **not** use `import type` — all imports are plain `import { ... }`. The bundler/TS compiler strips type-only usage, and isolated modules with `esModuleInterop` makes this safe. Don't add `import type` to new code. If a linter rule pressures you to, suppress it locally rather than spreading the inconsistency.

## Generics

- Single-letter generics (`T`, `R`, `K`, `V`) are normal.
- For multi-generic functions, descriptive names are fine but `T` prefix (`TFoo`) is not used.
- Variance / `const` modifiers (`<const T>`) are used when the input is meant to be inferred literally.

## Casts and assertions

**Before writing `as`, confirm it's necessary** — that the expression doesn't already have the type you want. A cast onto an already-valid expression isn't just noise: `as` *stops* TS from checking that the expression matches, so a redundant cast silently masks future drift (the underlying type changes, the cast hides the mismatch, the error surfaces somewhere else). Only cast where there's a genuine gap inference and narrowing can't close.

```ts
// Avoid — the expression is already CreditLine.Id; the cast does nothing but
// disable checking if creditLines.activeCa() later changes shape
const id = creditLines.activeCa()?.id as CreditLine.Id;

// Good — no cast; the type is already correct
const id = creditLines.activeCa()?.id;

// Good — cast warranted: a route param is `string`, narrowed by hand to the branded id
const id = params.tierOrProductId as Product.Id;
```

- `as Foo` is acceptable when you've established the fact by hand and TS genuinely can't follow (e.g. a `string` route param you know is a branded id) — not as a reflex when an expression's inferred type already satisfies the target.
- Prefer a narrowing helper over `as` whenever one exists (see "Precise typing: narrow, don't assert").
- `!` is used for "I asserted this is non-null upstream" — common at the start of `let x: Foo = undefined!`-style refs that get assigned synchronously by JSX `ref={...}`.
- `// @ts-expect-error` is preferred over `// @ts-ignore` when bypassing a known TS bug or unsafe-but-correct cast; add a one-line reason.

## Module shape

For non-component modules, the typical shape is:

```ts
import Other from "./Other.ts";

namespace Foo {
  export type X = ...;
  export const fn = ...;
}

export default Foo;
```

Re-exports (`export * from "./Foo"`, `export { default } from "./Foo"`) are how barrel files compose; don't add a barrel unless the package needs one externally.

## API design: Chainable over options

For utility functions with modifiers, prefer `Chainable` (from `@repo/utils/Chainable`) over an options-object argument. Chainables read as fluent method chains; options-object signatures read as positional `{ ... }` blobs at every call site.

```ts
// Options form
UNumber.format(123, { withSign: true, pad: 4 });

// Chainable form — preferred
UNumber.format.withSign.pad(4)(123);
```

A `Chainable` is defined with a factory plus a record of modifiers. Three modifier forms:

```ts
export const search = Chainable.create(
  Chainable.wrapFactory(
    ({ exclude = [] as string[], max = Infinity, caseSensitive = false }) =>
      (text: string, query: string) => {
        /* ... */
      }
  ),
  {
    // 1. Object literal — merged into options at access time (static setting)
    caseSensitive: { caseSensitive: true },

    // 2. Function returning options — derives from current options, no call-site args.
    //    For appending to a list, omitting a key, conditioning on existing state.
    //    Call site: search.excludeWhitespace(text, query)
    excludeWhitespace: (options) => ({
      ...options,
      exclude: [...options.exclude, "\\s"],
    }),
    unbounded: (options) => UObject.omit(options, ["max"]),

    // 3. Function returning function returning options — value modifier with call-site args
    //    Call site: search.limit(10)(text, query)
    limit: (options) => (n: number) => ({ ...options, max: n }),
  }
);
```

- **Form 1 (object literal)** — read as a property access (no parens). Modifier sets fixed values.
- **Form 2 (single function)** — read as a property access. Modifier reads current options to derive new ones, no call-site args.
- **Form 3 (function returning function)** — read as a method call. Modifier takes call-site args.

**Don't annotate the factory's options parameter** — its type is inferred from the destructure defaults; re-stating it duplicates the shape (see "Co-locate types with values"). Use an inline `as` on a single default when the literal isn't precise enough on its own.

### Edge cases

`Chainable` is the default for most modifier scenarios. Three need care:

1. **An option affects the output type** — `Chainable` works, but `Chainable.create`'s default inference assumes modifiers don't change the return type. To propagate modifier types through to the return, write a separate manual `type` definition. Worth it for widely-used utilities; for one-off internal helpers an options argument may be lighter.
2. **An option affects another option's type** (discriminated-union modifiers) — same: `Chainable` works with a custom type definition; options can express it inline. Pick by which reads cleaner.
3. **The option's type depends on the function's subject** (the value operated on) — use options. Chainable modifiers are applied _before_ the subject is known, so they can't be typed against it; options at call time can.

## Don't

- Don't reach for TypeScript `enum` — use union literals (`"a" | "b"`) or const objects + `keyof`.
- Don't write JSDoc just to describe parameter names — the types already describe the shape.
- Don't introduce new `interface Props extends ...` — use `type` + `UObject.Override`.
- Don't add `import type`.
- Don't restate a shape in a separate `type` when an inline `as` / `satisfies` would co-locate it.
- Don't type an entity id as bare `string`/`number` — use `Tagged<string, "Name">`.
- Don't put a union's source list as a sibling const — nest it at `<Type>.list` and derive the type with `(typeof Type.list)[number]`.
- Don't reach for `!` / `as` to dismiss `T | undefined` from indexed access — narrow with a type-predicate helper (`UArray.hasLengthOf.atLeast`, `UBoolean.isTruthy`, …) so the type stays honest.
- Don't add a cast to an expression that's already the right type — a redundant `as` does nothing but disable checking and mask future drift. Confirm the cast is necessary first.
- Don't hand-write a union/string-literal type for values already defined elsewhere (overlays, a list) — derive it with `keyof`/`typeof`/indexed access.
