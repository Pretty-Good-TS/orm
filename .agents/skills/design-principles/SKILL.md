---
name: design-principles
description: Language-agnostic design principles for this repo — make invalid states unrepresentable, scope each abstraction to one responsibility, extract by concept (not to shorten). Use when designing a type, interface, function, module, or component — modeling state, deciding what to expose or accept as options, or whether to break code apart.
---

# Design principles

High-level design rules, independent of language or framework. They govern how you shape types, functions, modules, and components — how state is modeled, what an abstraction exposes, and how code is divided. For language-level mechanics (immutability, iteration, comments) see `code-style`; for type-system syntax see `typescript-conventions`.

## Make invalid states unrepresentable

Model data so that states which can't validly occur **cannot be constructed**. If the type system can't represent an illegal combination, you never write code to handle it and it can never arise at runtime.

The most common lever: a **discriminated union** instead of several independent optional/boolean fields whose combinations include nonsense.

```ts
// Avoid — loading + error + data can all be set at once; every reader must
// guess which combination is "real" and handle the impossible ones.
type State = {
  loading: boolean;
  error?: Error;
  data?: Result;
};

// Good — exactly the three states that can occur; the compiler enforces it.
type State =
  | { status: "loading" }
  | { status: "error"; error: Error }
  | { status: "ready"; data: Result };
```

Apply it whenever two pieces of data are correlated:

- Mutually-exclusive choices → one union field, not parallel booleans (`variant: "a" | "b"`, not `{ a?: boolean; b?: boolean }`).
- "A requires B" → put B inside the variant that has A, so B can't be present without A (or absent with it).
- A distinguishable "not yet" state → a sentinel the type forces you to handle (e.g. `null` for un-fetched vs `[]` for fetched-empty — see `state-management`).

When designing any type, ask: "what combinations does this allow that should never happen?" If there are any, reshape until there aren't. Component-level applications of this rule (variant vs flag, slots) live in `solid-components`.

## Fail fast on the unexpected

When you reach a state or input you have no _defined_ handling for — for any reason: a broken invariant, malformed data, an enum case you didn't expect, a value the type says can't be there but is — **throw clearly at the point you detect it** instead of silently degrading, rendering a broken state, or returning a plausible-looking wrong value. A loud failure at the seam is debuggable; a silent one surfaces somewhere far away, or never, as quietly-wrong behavior.

The cause doesn't matter — caller bug, bad upstream data, an unhandled branch. What matters is that you _don't have a real answer_ for this case, so guessing one hides the problem.

```ts
// Good — the type allows `variant` to be absent (it can come from a provider),
// but reaching here without one is a state we have no real handling for. Say so.
const variant = props.variant ?? ctx.variant;
if (!variant)
  throw new Error(
    "Detail: variant required — pass it directly or via Detail.PropsProvider"
  );

// Avoid — silently picks a default, hiding the problem; the wrong layout ships
const variant = props.variant ?? ctx.variant ?? "row";
```

- This is the runtime complement to _make invalid states unrepresentable_: encode the constraint in the type when you can; throw when you can't.
- Cover the cases you didn't expect, too. A `switch` over a union should throw in its `default` (or use an exhaustiveness check) rather than fall through silently — an unhandled case is exactly the unexpected input this rule is about.
- For genuinely-unfinished paths use the `TODO` error / `UFunction.todo` (from `@repo/utils`) rather than a stub that returns something — an unimplemented path should fail, not fake success.
- Error messages name the thing and the fix ("`Detail`: variant required — pass it directly or via …"), so the throw is actionable without opening the source.
- The line is _defined handling_ vs _no defined handling_ — not _expected_ vs _unexpected_ cause. Conditions you've decided how to handle (a network failure you capture, user input you validate with a message, a missing-but-optional value with a real default) are handled, not thrown — see `error-handling`. Fail-fast is for the cases you have no real answer for.
- In reactive code the guard must run in a reactive context or it only checks once — see `solid-components` (reactive guards go in `createComputed`).

## Functional core, imperative shell

Keep computation pure and push side effects to the edges. The **core** — transforms, derivations, domain logic, formatting — takes values and returns values, with no I/O, no mutation of inputs, no reaching into stores or the DOM. The **shell** — the thin outer layer where effects are unavoidable — does the network calls, store writes, navigation, analytics, and DOM work, and hands data to the core to compute with.

```ts
// Avoid — a "compute" function that also performs the effect; core and shell tangled
function applyDiscount(cart: Cart) {
  const next = { ...cart, total: cart.total - discountFor(cart) };
  setCart(next); // side effect buried inside the calculation
  return next;
}

// Good — pure core returns a value; the caller (shell) performs the write
const discounted = applyDiscount(cart); // pure: Cart -> Cart
setCart(discounted); // effect, at the edge
```

A pure core is testable without mocks and reasoned about in isolation; effects, confined to the shell, are few and localized. This principle isn't new guidance so much as the shape the other rules already produce — it's the reason behind them:

- Pure values, no mutation → `code-style` (immutability).
- Effects confined to the shell → `state-management` (side effects live in feature-store actions, not components/memos) and `routes-and-overlays` (don't call the backend from components).

When writing a function, default to making it pure and returning its result; only reach into a store, the network, or the DOM when the function's job genuinely _is_ that effect.

## Single source of truth

Every fact is defined in exactly one place; everything that needs it is _derived_ from there, never restated. Two hand-maintained representations of the same fact will drift, and nothing flags the gap. Treat any hand-kept copy of something already defined elsewhere as a smell to remove — this applies all the way down, not just to obvious large duplications.

It shows up at every layer:

- **Types from their definitions** — `keyof typeof overlayMap`, `track` from the event schema, `(typeof Type.list)[number]`. Never hand-write a union restating values defined elsewhere (see `typescript-conventions`, "derive types from their source").
- **One shape definition** — attach the type to the value with `as`/`satisfies` rather than declaring a separate `type` the value re-implements (see `typescript-conventions`, "co-locate types").
- **One domain model** — external/wire shapes are normalized once at the boundary; the interior reads the single model, not the raw shape in N places.
- **Derive, don't duplicate, runtime state** — compute with `createMemo` from the source signal instead of copying it into a second signal kept in sync (see `state-management`).
- **One place a value lives** — view-determining state in the URL, not mirrored into a signal too (see `routes-and-overlays`).

The instinct: before you write a value, a type, or a constant, ask "is this already defined somewhere?" If so, point at it or derive from it.

## Normalize to the invariant, don't patch in place

When you modify a structured artifact that carries an invariant — a sorted/grouped list, a registry, a `package.json` block, generated output — re-derive the whole thing to that invariant from `(current contents + your change)`, rather than surgically computing _where the new entry goes_. Re-derivation is idempotent (running it again changes nothing) and self-healing (it corrects pre-existing drift); an in-place insert silently assumes the existing structure is already correct, and quietly rots when it isn't.

**Trigger:** you're writing code to find the insertion index, or asking "where does this go?" — stop. Compute "what is the correct whole?" and emit that instead. A re-sort/normalize that happens to no-op on already-correct input is the goal, not a one-shot patch.

This pairs with **representation choice**: model working data in the shape its operations actually need, and when that working set is a _projection_ of a larger structure, keep it in that structure's own shape so no encode/decode layer sits between them. If you find yourself writing a `toX`/`fromX` pair to convert your in-memory model back into the thing you read it from, you probably picked the wrong shape — store what you'll write back.

## Scope each abstraction to one responsibility

An interface, type, module, function, or component owns **exactly one concern**, and that scoping shows up three ways:

1. **Exposes only what belongs to that concern.** A type carries fields for the thing it models, not for adjacent concerns. A module exports what its name promises, not a grab-bag.
2. **Does exactly what its name says** — no hidden behavior, no side effects the name doesn't imply. A reader who knows the name should be able to predict what calling it does.
3. **Only takes options that serve its own responsibility.** A parameter or option must configure _this_ concern. Don't bolt on options that belong to a different one.

```ts
// Avoid — formatMoney's job is formatting; logging is a different concern
// that has no business in its option bag.
formatMoney(cents, { locale, logToAnalytics: true });

// Good — options all serve "how to format money"
formatMoney(cents, { locale, alwaysShowCents: true });
```

```ts
// Avoid — name says "get", but it also writes. The hidden mutation is a
// second responsibility the caller can't predict from the name.
function getActiveAccount() {
  const account = store.accounts.find((a) => a.active);
  store.lastAccessed = account.id; // surprise side effect
  return account;
}

// Good — does only what it says; the caller sequences the write separately
function findActiveAccount() {
  return store.accounts.find((a) => a.active);
}
```

When a function or type starts accumulating options or fields that don't all serve one concern, that's the signal it's doing two things — split it along the concern boundary. (Related, narrower applications: namespace functions take their own subject first — see `typescript-conventions`; components own behavior via variants/flags but delegate content via slots — see `solid-components`.)

## Take the narrowest input the operation needs

A function accepts the smallest slice of data its logic actually touches — not the broad container it was pulled from. The alias-sorter takes the alias map, not the whole `package.json`; a price formatter takes the amount, not the order. Reaching into a wide object (or a freshly parsed file) for one part couples the function to a shape it has no reason to know, obscures what it really depends on, and makes it un-testable without constructing the whole container.

Keep the unwrap-and-reassemble of the container in the caller — the **imperative shell** (above): read/parse the file, pluck the slice, hand it to the narrow transform, splice the result back. The transform stays pure and is exercised with a literal of just its slice.

```ts
// Avoid — the helper swallows the whole file: parses it, reaches for one key,
// and rebuilds it. It now knows about `package.json` to sort some names.
function sortAliases(packageJsonSource: string): string {
  const pkg = JSON.parse(packageJsonSource);
  return JSON.stringify({ ...pkg, scripts: reorder(pkg.scripts) });
}

// Good — the transform takes only what it touches; the shell owns the container.
const sorted = (aliases: AliasMap): AliasMap => /* reorder, return */;
// caller (shell): parse → slice → transform → splice back → write
const pkg = JSON.parse(source);
const next = { ...pkg, scripts: { ...sorted(aliasesOf(pkg.scripts)), ...tasks } };
```

**Trigger:** you're passing a whole parsed file / config object / "god" record and the body reads one part of it — pass that part instead. About to `JSON.parse` or deep-destructure _inside_ a helper? That unwrapping belongs at the call site.

## Push complexity into the abstraction, not onto the caller

Given a choice between a harder _implementation_ and a harder _interface_, take the harder implementation. Concentrate complexity inside an abstraction so its surface is simple and hard to misuse — the implementation is written once, the interface is used everywhere. A simple wrapper that barely hides anything (and leaves callers to do the real work) is the worse trade.

This is why the repo's utilities carry elaborate internals behind small surfaces:

- Precise utility _types_ — `UArray.hasLengthOf.atLeast` does intricate tuple-length type work internally so the call site is just a narrowing check and the result is correctly typed, no `!` (see `typescript-conventions`, "narrow, don't assert").
- `Chainable` has substantial machinery so callers get a fluent, discoverable API instead of an options blob (see `typescript-conventions`).
- Feature stores, `<Form>` submission, the overlay registry — all absorb wiring so feature code stays declarative.

The complexity must **buy a genuinely better interface for real callers** — simpler, safer, or more automatic usage that's actually exercised. It's not license to gold-plate: machinery that exists for hypothetical flexibility, or that makes the interface _more_ complex, is the failure mode this principle is often mistaken for. The test is the caller's experience, not the implementation's cleverness.

(This pairs with _scope to one responsibility_: a deep abstraction does one thing, but hides a lot of how. Cohesive **and** deep, not shallow pass-throughs.)

## Extract by concept, not to shorten

Pull code into its own function/module when it is **an independent concept with a clear, single name** — something a reader (or another call site) would recognize as one idea. The name is the test: if you can name the extracted piece after a coherent concept, extracting clarifies; if the best name you can find is `part2` / `handleStep` / `doRest`, the extraction is artificial.

**Length is not the trigger.** A long function that is one sequential procedure — do A, then B, then C, in order, each step only meaningful here — is fine left whole. Splitting it into `step1()`/`step2()`/`step3()` that are each called once and only make sense in sequence doesn't decompose anything; it scatters one procedure across names that don't stand on their own and forces the reader to jump around to follow a straight line.

```ts
// Avoid — extracted only to shorten; the pieces aren't independent concepts,
// they're three contiguous slices of one procedure read in order.
async function checkout(cart: Cart) {
  await step1(cart);
  await step2(cart);
  await step3(cart);
}

// Good — left as one procedure; it reads top to bottom as a single flow.
async function checkout(cart: Cart) {
  const totals = computeTotals(cart); // extracted: a real reusable concept
  const payment = await charge(totals); // extracted: a real reusable concept
  await recordOrder(cart, payment); // extracted: a real reusable concept
}
```

The gate is always the same one question: **is this a coherent, nameable concept?** Only if the answer is yes do you extract. These factors then make extracting a concept _more clearly worth it_ — but none of them is a trigger on its own:

- It's worth **testing in isolation**.
- It's a genuinely **different level of abstraction** that's cluttering the main flow.
- It's **used in more than one place** — but only when the uses are _the same concept_, not merely similar-looking code (see below).

"This function is long" is not on that list. Neither is "this code appears twice."

### Reuse is never the reason by itself

Duplication is not automatically a problem, and removing it is not automatically a fix. Two fragments that look alike may be two different concepts that happen to resemble each other right now. Extracting them into one shared function couples them: a change needed by one caller is forced onto the other, and the shared function grows flags to paper over the divergence — the classic wrong-abstraction spiral.

```ts
// Avoid — deduped because the code looked the same, not because it's one concept.
// `formatLabel` now serves two unrelated callers; the `forInvoice` flag is the
// tell that they were never the same thing.
function formatLabel(name: string, forInvoice: boolean) {
  return forInvoice ? `${name.toUpperCase()} (INVOICE)` : name.trim();
}
```

Extract on reuse only when the two sites are genuinely the same concept and _should change together_ — when a future change to the rule should, by definition, apply to both. If they could reasonably diverge, leave the duplication; two copies free to evolve independently beat one tangled abstraction.

## Don't

- Don't model state with independent flags/optionals whose combinations include impossible ones — use a union that can only represent valid states.
- Don't silently default, no-op, or fall through past a state you have no real handling for — throw where you detect it (and use `TODO`/`UFunction.todo` for unimplemented paths). Reserve graceful handling for conditions you've actually decided how to handle.
- Don't give a function options, or a type fields, that serve a concern other than its own.
- Don't add hidden behavior a function's name doesn't imply.
- Don't bury a side effect (store write, network, DOM, navigation) inside a function that computes a value — keep the core pure and let the caller perform the effect.
- Don't extract code solely to reduce a function's length, and don't extract solely because code is duplicated — the gate is "is this a coherent, nameable concept?" Reuse, testability, and abstraction level only reinforce extracting something that already passes that gate.
- Don't dedupe similar-looking code that represents two different concepts — coincidental duplication left alone beats a shared abstraction with divergence flags.
- Don't push complexity onto callers to keep an implementation simple — absorb it behind the interface, as long as the complexity buys genuinely simpler/safer usage (not gold-plating).
- Don't keep a hand-maintained copy of a fact defined elsewhere — derive it. Two representations of one fact drift.
- Don't surgically insert into an ordered/grouped structure — re-derive it to its invariant so the transform is idempotent and self-healing.
- Don't add a `toX`/`fromX` conversion pair around your working model — store it in the shape you read and write, so there's nothing to convert.
- Don't take a broad container (a whole parsed file, a god object) when the operation uses one slice — accept the slice; unwrap and reassemble in the caller.
