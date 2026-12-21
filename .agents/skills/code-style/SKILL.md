---
name: code-style
description: General code craft for JS/TS in this repo, independent of the type system — comments, immutability (const / no-mutation), iteration (for...of, Range), reaching for named primitives over hand-rolled loops/reduce/rank-sorts, callback wrapping, arrow body style, async style. Use whenever writing or editing any .ts/.tsx/.mts code. For type-system conventions (type vs interface, generics, satisfies) see typescript-conventions.
---

# Code style

Language-level conventions that apply regardless of the type system. For type-system usage see `typescript-conventions`.

## Comments

**Default to no comments.** Code stands on its own — well-named identifiers tell a reader what something is and does. Comments add noise unless they're carrying information the code can't.

A comment is appropriate only when **all** of the following are true:

1. **The information is intrinsic to the code itself** — a non-obvious invariant, a workaround for a specific bug, a subtle ordering requirement, a constraint imposed by an external system, behavior that would surprise a reader.
2. **It would still be relevant six months from now** to someone reading the file cold, with no knowledge of how the code came to be.
3. **It's not retrievable from another source** — the PR description, the linked issue, the spec, or the surrounding code.

If a comment fails any of these, delete it.

### Don't comment from prompt context

The failure mode to watch for: writing comments that exist because the _prompt or spec mentioned something_, not because the _code itself_ needs them. Examples of comments that should never be in the output:

```ts
// Avoid — restating the spec / task framing
const overlay = useOverlay(ChangeEmail); // overlay hook per the spec
function Detail(_props: D<Detail.Props>) { // designed per the use cases in the spec
const total = UArray.sum(items, (i) => i.amount);  // computed sum instead of inline reduce, per the convention

// Avoid — restating a convention or skill
type Props = UObject.Override<...>; // using UObject.Override per conventions
const [user] = useUser(); // feature-store consumer

// Avoid — narrating the implementation
// First, get the active credit account
const id = creditLines.activeCa()?.id;
// Then call the update action
await setCreditLines.updateAutopay(id, { enabled: false });

// Avoid — referencing the current task / fix
// Added to fix the issue described in the spec
if (!variant) throw new Error(...);
// Cancel button — closes without confirming, per spec
<Button onClick={...}>Keep autopay on</Button>
```

None of those carry information that wouldn't be obvious to a reader looking at the file fresh. They're all variations of "the prompt told me to do this" — and the prompt won't be in the file forever.

### Comments worth keeping

```ts
// Good — surprising invariant
// activeCa() is guaranteed non-null inside this overlay because it's only
// reachable from the autopay-management view which requires an active account.
const id = creditLines.activeCa()!.id;

// Good — workaround for an external bug
// Stripe's PaymentElement re-mounts on locale change; rebuild the controller
// each time to avoid stale handlers.

// Good — non-obvious ordering
// Must run before the feature-store provider mounts — registers translation
// keys that the initial state references.
loadTranslations.init();

// Good — constraint imposed by an external system
// Backend rejects requests where `password` is set without `email`.
```

### Forms of comment

- Single-line `//` for the rare local "why" note.
- JSDoc (`/** ... */`) only for exported helpers whose behavior isn't obvious from the signature. Don't write JSDoc just to restate parameter names — the types describe the shape.
- No file-level banner comments.
- `// TODO:` / `// FIXME:` are fine for tracked work — keep them short; the issue/PR carries the details.

### Audit before submitting

Read each comment you've added and ask: "if I delete this, what does a future reader lose?" If the answer is "nothing meaningful" — they could figure it out from the code itself, or it's restating something the prompt told you — delete it.

## Naming

### Name by intent, in the domain's vocabulary

A name says what the thing _is_ or _does_ in domain terms — not how it's implemented or what type it holds. Reuse the codebase's existing vocabulary for a concept: if the domain calls it a credit line, it's `creditLine` / `creditLines`, not `acct` or `data`.

```ts
// Avoid — generic, type-encoded, implementation-detail, or numbered names
const data = await api.accounts.GET({});         // what is it? → accounts
const arrItems = rows.filter((r) => r.active);   // → activeRows
const mappedUsers = users.map(normalize);        // names the step, not the result → normalizedUsers
function handleClick2(e) { ... }                 // → onConfirmTap

// Good — names state intent in domain terms
const accounts = await api.accounts.GET({});
const activeRows = rows.filter((r) => r.active);
const normalizedUsers = users.map(normalize);
```

- Booleans read as predicates — `isActive`, `hasError`, `canSubmit`, `needsReverification`.
- Functions are verb phrases for what they do (`fetchUser`, `normalize`, `findActiveAccount`); values are nouns for what they are.
- Don't reach for placeholders (`data`, `item`, `tmp`, `result`, `value`) when the thing has a specific meaning, and don't disambiguate with number suffixes (`user2`) — find the distinguishing word.
- Name length tracks scope: a one-line callback can use `x` / `i`; a module-level export needs a descriptive name. Don't abbreviate domain terms in wide scopes.

### Don't repeat the scope's context

A name is always read _through_ its enclosing scope — its namespace, object, feature, module, class, or function. Whatever context the scope already supplies, the name must not repeat. Repetition (a "stutter") adds length and reads worse at every call site.

The enclosing scope provides the context; the name supplies only what's left:

```ts
// Avoid — the scope already says it
user.userName;                       // → user.name
Color.colorFromHex(hex);             // → Color.fromHex(hex)
class Button { renderButton() {} }   // → render()
namespace UArray { arrayMap() {} }   // → map()
type State = { stateStatus: ... };   // → status

// Good — the call site reads cleanly because the scope carries the context
user.name;
Color.fromHex(hex);
button.render();
UArray.map(xs, fn);
```

This applies to every kind of scope: properties under an object/type, members under a namespace, methods on a class, fields keyed under a category. When you name something, mentally prepend the scope and drop any word the scope already implies.

The same idea drives category-implied verbs: when a named group exists precisely _because_ its members all do one kind of thing, the members don't restate that kind. (e.g. feature-store `mutations`/`actions` are never `set`-prefixed — see `state-management`.)

## Immutability — prefer `const`, avoid `let`, don't mutate data structures

Immutable data flow has **two parts** that go together:

1. **Default to `const`** for bindings. Reach for `let` (or `var`) only inside a tightly-scoped utility function where a local accumulator is genuinely the cleanest expression and matters for performance.
2. **Don't mutate data structures**, even ones bound to `const`. `const arr = []; arr.push(x)` is the same problem dressed up — the binding is non-reassignable but the array contents are still being mutated. Build a new value instead.

```ts
// Good — derive new values, don't mutate inputs
const filtered = items.filter((i) => i.active);
const total = UArray.sum(items, (i) => i.amount);
const grouped = Object.fromEntries(items.map((i) => [i.id, i]));
const withExtra = [...items, newItem];
const merged = { ...obj, x: 1 };
const sorted = [...items].sort(Compare.comparator((i) => i.name)); // sort mutates; spread first

const status = (() => {
  if (loading) return "loading";
  if (error) return "error";
  return "ready";
})();

// Avoid — `let` accumulating across normal application code
let status = "loading";
if (data) status = "ready";
if (error) status = "error";

// Avoid — mutating a const-bound data structure
const out = [];
for (const x of items) out.push(transform(x)); // use .map
items.sort(Compare.comparator((i) => i.name)); // mutates items; use [...items].sort
Object.assign(obj, { x: 1 }); // use { ...obj, x: 1 }

// Acceptable — tightly-scoped accumulator inside a leaf utility, for performance
function dedupe<T>(xs: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const x of xs) {
    const k = key(x);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}
```

Mutators to watch: `Array.prototype` mutators (`push`, `pop`, `shift`, `unshift`, `splice`, `sort`, `reverse`, `fill`, `copyWithin`), `Object.assign(target, ...)`, `Map.set` / `Set.add` on shared instances, `delete obj.x`. Each has a non-mutating alternative (`[...arr, x]`, `arr.slice(0, -1)`, `[...arr].sort(...)`, `[...arr].reverse()`, `{ ...obj, x }`, new `Map`/`Set` from spread).

The carve-out is the same for both parts: inside a leaf utility where the algorithm builds a result one element at a time and the non-mutating form would be measurably slower or noticeably uglier, mutating a _locally-created_ accumulator is fine. The rule is about not mutating values that escape the function's scope (arguments, shared state, shared collections), and not using mutation as a sequencing tool when a derivation would do.

In reactive code the bias is the same: derive with `createMemo`, not by `let`-ing a local and reassigning in an effect; update stores via `reconcile(...)` / the setStore path syntax, not in-place mutation (see `state-management`).

`Readonly<T>` / `readonly` modifiers are **not** sprinkled on prop types or general data shapes — that's a visual-noise tradeoff, not a license to mutate. Add `readonly` only when (a) the type is a public utility API where mutation would be a misuse worth flagging, or (b) you're authoring a deeply-immutable primitive.

## Iteration: `for...of`, not `forEach`

For iterating, use **`for (const x of xs)`** — not `xs.forEach(...)`.

```ts
// Good
for (const item of items) {
  log.info(item);
}

// With index
for (const [index, item] of items.entries()) {
  log.info(index, item);
}

// Avoid
items.forEach((item) => {
  log.info(item);
});
```

`for...of` is preferred because:

- `await` works inside the loop body. `forEach` swallows promises silently — `items.forEach(async (x) => await ...)` returns immediately.
- `break` / `continue` / early `return` from the enclosing function all work as written.
- Stack traces don't go through an extra callback frame.
- No callback allocation per iteration.

`map`, `filter`, `reduce`, `flatMap`, `some`, `every`, `find` stay — they produce a value. The rule is specifically against `forEach` (a loop with a discarded result).

### `Range(n)` for array creation and counted loops

`Range` (from `@repo/utils/Range`) is the standard for length-N integer sequences. `Range(n)` → `[0, …, n-1]`; `Range(start, end)` → `[start, …, end-1]`. It produces precise tuple types for small fixed `n`.

**Array creation** — `Range(n).map(...)` instead of `Array.from({ length: n }, ...)`:

```ts
import Range from "@repo/utils/Range";

// Good
const cells = Range(n).map((i) => makeCell(i));
const zeroes = Range(n).map(() => 0);

// Avoid
const cells = Array.from({ length: n }, (_, i) => makeCell(i));
```

**Counted loops** — `for (const i of Range(n))` instead of a bare numeric `for`:

```ts
// Good
for (const i of Range(n)) {
  doSomething(i);
}

// Avoid — needs a mutable `let i` counter
for (let i = 0; i < n; i++) {
  doSomething(i);
}
```

A `for ... in Range(n)` form is also supported — a project Babel pass compiles it to a plain numeric `for` loop, so there's no array-allocation overhead at runtime.

### Don't hand-roll a named operation — reach for the primitive

If what you're writing has a one-word name (`sum`, `keyBy`, `partition`, `groupBy`, `sort`, `dedupe`, `min`, `count`, ...), there is almost certainly a primitive for it: an augmented global (`Object.groupBy`, `Object.fromEntries`, `Array.prototype.toSorted`/`toSpliced`) or a `@repo/utils` helper. Hand-rolling it with a loop, an accumulator, or an inline `reduce` is the smell. These specific drafts should trigger a stop-and-swap:

| You're about to write…                                         | Reach for instead                                                                                                                   |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| a `for` loop building an object/array, or an inline `reduce`   | `Object.fromEntries(items.map(...))`, `Object.groupBy`, `UObject.partition`, a `UArray` helper                                      |
| tracking an index to `splice`/insert into the "right" spot     | re-derive the whole ordered result (see `design-principles`, "Normalize to the invariant")                                          |
| a numeric rank `0`/`1`/`2` inside a sort comparator            | sort by a declarative `["a", "b", ...] as const` order list — `Object.groupBy` then concat in order                                 |
| `new Set([...]).has(x)` / `array.includes(x)` on a literal set | `UArray.includesLiteral(list, x)` — it also narrows `x` to a member                                                                 |
| `as`/`!` to force a value into the type you want               | narrow with a predicate; mint branded (`Tagged`) values only at construction (see `typescript-conventions`, "narrow, don't assert") |
| deriving a value only to branch on it                          | if it's used only to classify, write a **predicate** (`(x) => boolean`), not extract-then-compare                                   |

```ts
// Avoid — inline reduce whose meaning is just "keyBy id"
const byId = items.reduce<Record<string, Item>>(
  (acc, x) => ({ ...acc, [x.id]: x }),
  {}
);
// Good
const byId = Object.fromEntries(items.map((i) => [i.id, i]));
```

Check `utilities-reference` first. If the named concept isn't there yet, add it to the right `U*` namespace rather than inlining. A loop/`reduce` stays only for genuinely bespoke folds with no name.

### Sort comparators: `Compare.comparator`

Build sort comparators with `Compare.comparator` (from `@repo/utils/Compare`), not a hand-written `(a, b) => ...`. Pass a **selector** that returns the orderable value (string, number, Date, boolean, nullable); the comparator handles the comparison.

```ts
// Good — selector; readable, handles types/nullables correctly
const sorted = [...items].sort(Compare.comparator((i) => i.dateAdded));

// Multi-key — pass an array of selectors (primary, then tiebreakers)
const sorted = [...items].sort(
  Compare.comparator((i) => [i.tier, i.createdAt])
);

// Avoid — hand-rolled comparison
const sorted = [...items].sort((a, b) => (a.dateAdded < b.dateAdded ? -1 : 1));
```

For null ranking use `Compare.order.asc` / `.desc` (`.nulls("high" | "low")`). Remember `sort` mutates — spread first (`[...items].sort(...)`), see Immutability above.

## Passing callbacks

When passing a function reference into another function (`then`, `catch`, `map`, event listeners, etc.), **wrap it in an arrow** instead of passing the method directly:

```ts
// Good — the arrow preserves `this` and isolates from arity changes
promise.then((value) => {
  doSomething(value);
});
button.addEventListener("click", (e) => {
  handler.handle(e);
});

// Avoid — bare method reference loses `this` binding
promise.then(doSomething);
button.addEventListener("click", handler.handle);
```

Prefer the arrow form even when the method looks like a free function. It's resilient to:

- `this`-binding loss when the method is later reassigned or moved to a class.
- Silent arity changes (`Array.map` passes `(value, index, array)` — `items.map(parseInt)` is the classic footgun).
- Adding instrumentation around the call site later.

## Arrow body style

Use a **block body** (`(x) => { foo(x); }`) when the return value isn't meaningful, and an **expression body** (`(x) => foo(x)`) only when the caller consumes the result.

```ts
// Good — return value is discarded; block body makes that explicit
promise.then((v) => {
  sideEffect(v);
});

// Good — return value flows through; expression body is intentional
const doubled = items.map((n) => n * 2);
```

Implicit returns from expression bodies leak unintended values into `.then` chains, return-checked callbacks, JSX (booleans render as text), and array methods that branch on return value. The block body says "this is a statement, not an expression."

## Async style

- Plain `async`/`await` is the default.
- Promise `.then`/`.catch` chains are also fine — use whichever reads cleaner at the site.
- `try`/`catch` is used sparingly — usually only at boundaries (event handlers, top-level effects). Reach for `better-result`'s `Err`/`Ok` (and `Effect` in Deno scripts) before `try`/`catch` in business logic.
- Don't add error handling for cases that can't happen. Let the throw propagate to the boundary that owns it.

For how errors flow through the app (boundaries, capture, telemetry), see `error-handling`.

## Don't

- Don't write comments that restate the spec, the task, or a convention. Comment only intrinsic, durable, non-retrievable information.
- Don't use `forEach` — use `for...of`.
- Don't reassign `let`s across normal application code, or mutate data structures you didn't locally create. Derive new values.
- Don't hand-roll an operation that has a one-word name (`groupBy`, `partition`, membership, `keyBy`, ...) with a loop / accumulator / inline `reduce` — reach for the augmented global or `@repo/utils` primitive.
- Don't hand-write a sort comparator (`(a, b) => ...`) — use `Compare.comparator(selector)`.
- Don't pass bare method references as callbacks — wrap in an arrow.
