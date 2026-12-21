# ESLint plugin (plan)

Status: DESIGN, not implemented. Date: 2026-07-10. Division-of-labor twin
of [typed-capabilities.md](typed-capabilities.md): lint owns exactly what
the type system was PROBED and cannot hold — closure shape, pipe order,
member placement. Every tier-1 rule below cites the probe or pin that
proved the type-level dead end; that citation is the rule's reason to
exist, and a rule without one should be argued down.

General mechanics, shared by all rules:

- **Gate on import source**, the babel transform's precedent
  (`options.modules`): a rule fires only when the identifiers involved
  trace to this package's imports. No global name heuristics.
- Tier 1 needs only espree scope analysis — no type services. Rules that
  want type information say so below and degrade to a documented
  heuristic without it.
- RuleTester fixtures should MIRROR the runtime/type pins they guard
  (same shapes as tests/runtime/scopes.test.ts, columns pins, the
  one-level refusal tests) so the lint suite and the library suite can't
  drift apart silently.

## Tier 1 — documented runtime-only traps

**`no-same-block-scope-call`** — inside a `.scope({...})` block, a def's
body calling a SAME-block sibling (`q.scope2()` where `scope2` is defined
in the same object literal). It is a type error by necessity, not choice
(the ThisType channel was probed 2026-07-07 and is a dead end —
implementation-plan.md "the block rule"), so the workaround users reach
for is `(q as any).scope2()` — which RESOLVES at runtime and silently
forfeits typing and `narrows` flow. That cast-shaped silent trap is the
rule's whole target: flag same-block sibling references, through casts,
with the documented fix — "block order is the declared dependency order;
move the caller to a later `.scope` block." No autofix (moving defs
between blocks is a semantic decision).

**`column-combinators-outermost`** — a Column metadata combinator
(`primaryKey`, `generated`, `defaultTo`, `dbType`) piped INSIDE a wrapper
(`Column.Nullable(SomeColumn.pipe(Column.primaryKey))`) is invisible to
`Column.info` at the top node — a SILENT metadata drop, pinned and
documented (src/model/Column.ts "Apply them OUTERMOST",
implementation-plan.md 2026-07-07). Pure pipe-order syntax check;
autofixable by hoisting the combinator outside the wrapper.

**`outer-ref-one-level`** — outer references reach exactly ONE level out;
the builder refuses deeper captures loudly, but only when the query is
BUILT (src/model/Relation.ts one-level errors), and the type system
cannot hold this line: `RefOf` is deliberately unbranded per builder, so
a token captured from two builder-lambdas out typechecks. Closure-capture
depth is precisely what lint scope analysis does well: flag a comparison
argument whose token parameter is declared more than one builder-lambda
(`where`/`some`/`none`/`every` callback) above the use site — moving the
refusal from first execution to the editor.

**`no-type-literal-demands`** (added 2026-10-14) — a demand or
narrowing written as a TYPE literal: `Preload.Resolved<typeof M, { books:
{} }>`, `Preload.Demand<...>` and `Model.Includes<...>` positions given an
inline `{ ... }`, and `narrow<{ genre: "fiction" }>()`. Probed 2026-10-14
with the rename rig (tests/rename): TypeScript never puts type-literal
property keys in a rename group, so renaming the association or column
leaves these keys stale; the miss is loud (the `Includes` or column
constraint fails) but it is the one authoring position that cannot be
made editor-renamable ([renamable-references.md](../implemented/renamable-references.md)
"As built"). The rule points at the renamable idioms: `Preload.fn` for a
function over loaded records (the spec rides on the value), a spec
constant under `satisfies Model.Includes<M>` referenced by `typeof` for a
hand-written parameter type, and criteria `where({ col })` or a scope's
`narrows` instead of `narrow<...>()`. Allow a type argument that is a
`typeof` expression or an alias of one; only an inline type literal is
flagged. Low frequency by design (those idioms are the common paths), so
a warning, not an error.

**`association-in-chain`** (added 2026-10-28, cited by
[traits.md](../implemented/traits.md) ".associations: the one home" and the traits
build plan) — two directions of one rule. A class whose heritage traces
to `Model.define(...).base()` and whose body declares a property
initialized with `Association.hasMany`, `hasOne`, `belongsTo` or
`belongsTo.polymorphic`: reported at the property; autofixable by moving
the initializer into a new or existing
`.associations((Base) => class extends Base { ... })` step placed before
the first `.scope`. And a class expression inside an `.associations`
step that declares a method, an accessor, a static, or a field whose
initializer is not one of those four calls: reported at the member,
naming the class body after `.base()` as its home (an autofix moves a
method or static into the body; a field is left to the author, since its
meaning there differs). Both are the lint-time twins of runtime refusals
that fire at first reflection (the build found no type-level form: a
check of the step's members reads their types during base resolution and
cycles when two models each name the other in their steps). Pure syntax
checks; no type information needed.

**`hook-this-is-draft`** (added 2026-10-22, withdrawn 2026-10-27). It
flagged a `validate`, `beforeCreate` or `beforeUpdate` body method
written without the `this: Model.Draft<this>` parameter.
[traits.md](../implemented/traits.md) "Hooks: a chain step" moves hooks out of the
class body into `.hooks` blocks whose first argument is the draft, so
there is no `this` to retype and nothing for the rule to catch. Struck
rather than kept, since the trap it guarded no longer exists once that
builds.

## Tier 2 — better errors for known cryptic failures

**`preload-fn-beside-class`** — a `Preload.fn` value defined as a class
MEMBER dies with a bare TS7022 (self-reference through the `Includes`
constraint; thunks don't help — probed 2026-07-09). The rule recognizes
the member-form pattern and states the documented rule: preload values
live BESIDE the class, module-level. A diagnostic-quality rule: it turns
a dead-end compiler error into the fix.

**`prefer-model-is`** — `record instanceof SomeModel` narrows by class
derivation: it offers the model's columns on the true branch (declared
`Symbol.hasInstance`) but can never shrink the ELSE branch of a
polymorphic union; `Model.is(record, SomeModel)` is the precise form
(src/Model.ts doc). Runtime-identical, so a safe autofix. Recognizing
"a model class" is the wrinkle: with type services, check the class
extends a `Model.define` call; without, fall back to a configured
pattern — and say so in the rule docs.

**`temporal-polyfill-single-entry`** — `temporal-polyfill/global` is a
ONE-entry install (2026-07-08, with the TODO to drop it at node ≥ 26);
imports anywhere else make global installation order-dependent. Restrict
the import to the configured entry module. The rule's config is also the
natural grep target when the polyfill is finally dropped.

## Tier 3 — configurable policy

**`restrict-native-conditions`** — `Condition.native` is the IR's one
deliberate break with plain-JSON portability (a function only the
registered adapter can execute). A path-restricted rule ("only under
`src/adapters/**`", configurable) keeps anonymous native predicates out
of portable/shared modules — the cheap standing version of the deferred
type-level opacity brand. The message should name the graduation path
the library already documents (src/model/Condition.ts): an escape hatch
used twice becomes a `Condition.custom` declaration, which is portable
and needs no exemption.

**`no-query-in-loop`** — `await` of a model query verb inside a
`for`/`while` body, suggesting an `in` criteria batch or a preload. The
loadedness phantom already types away the classic N+1 on association
ACCESS; this catches the query-per-item loop types can't see. Advisory
and suppressible by design — the ORM-aware message (name the `in`
rewrite) is what distinguishes it from generic `no-await-in-loop`.

## Explicitly not lint

- **Dead predicates against narrowed domains** (`m.kind.eq("b")` after
  a chain that narrows `kind` to `"a"`) —
  [narrowed-where-refs.md](narrowed-where-refs.md). Same
  extracted-value argument as capabilities: the filters carrying such
  comparisons travel as typed values past lint's reach. A chain-local
  lint heuristic is that design's recorded FALLBACK if it dies — one
  diagnostic, one owner, decided there.
- **Capability usage on limited adapters** (correlated ref args,
  association aggregates) — [typed-capabilities.md](typed-capabilities.md).
  Types travel with extracted builder values (scope exprs, `Preload.fn`,
  filters as variables, distributed `Condition.custom`); lint scope
  analysis stops at the first function or module boundary. Lint's one
  advantage — seeing the closure itself — is not needed, because every
  capability door is call-shaped in the type surface.
- **Transaction-scope misuse** (statements bypassing the transaction's
  scoped adapter inside a `transaction` callback): resolved by the
  Effect-first rework ([effect.md](../implemented/effect.md), built
  2026-10-15). The Effect form provides the transaction's adapter as the
  `Orm.Adapter` service for the body, and with the per-model override
  deleted (2026-10-18) the only route that beats the service is an
  explicit `.on(adapter)` on the chain itself, which says what it does.
  The promise callback form keeps explicit `.on(tx)` routing, where an
  unbound terminal still escapes; a rule for that is declined for the
  reasons above (a terminal built elsewhere is not visible to lint).
- **Floating terminals** (`@typescript-eslint/no-floating-promises` with
  `checkThenables: true`): required, not optional, since the rework, and
  enabled in this repo's own `eslint.config.js` since 2026-10-18 (the
  only rule it carries; the plugin's recommended config will carry it
  too):
  every terminal is a lazy `Orm.EffectPromise`, so a dropped
  `relation.updateAll({...})` runs nothing. The thenable check is the
  stock rule's own option; the plugin's recommended config enables it.
