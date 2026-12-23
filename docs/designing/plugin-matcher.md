# Plugin.matcher: one extension channel (plan)

Status: DESIGN, not implemented. Date: 2026-10-09. Split out of
[derived-values.md](../implemented/derived-values.md), which needs one facet of it and
nothing else.

## Problem

An adapter has two extension channels. `plugins` is the extension entry
([plugins.md](../implemented/plugins.md)): statement middleware plus the
declarative facets `capabilities` and `conditions`. Beside it sits
`matcher?: Matcher.Extension` (Adapter.ts), a separate option carrying
in-memory evaluation overrides. That is the shape the `conditions: {
custom }` option had before it was folded into `Plugin.conditions` and
deleted, and it has the same cost: a package shipping a custom condition,
a derivation, and the matcher override that keeps them in parity ships one
plugin plus a second option the consumer wires by hand.

## What folds, and what does not

`Matcher.Extension` carries two different kinds of thing:

- **Semantics**: `ops` (operator evaluators) and `conditions.custom`
  (by-name evaluators for custom conditions). These are contributions:
  additive across a stack, last writer wins per key, exactly how
  `effectiveCapabilities` already composes. They fold into a
  `Plugin.matcher` facet, and a consumer layers an override without
  replacing the adapter's.
- **Data access**: `columns` (column schemas by table) and `tables` (rows
  by table). These are per-instance hooks. FakeAdapter supplies them from
  its own models and record-side serving supplies `columns` from model
  metadata. "Additive across the stack" has no meaning for them, and they
  are not something a package contributes. They stay adapter instance
  options.

So the facet is:

```ts
export type Plugin<P = any, E = P> = {
  readonly name: string;
  readonly capabilities?: ...;
  readonly conditions?: readonly Conditions.Binding<P>[];
  readonly derivations?: readonly Derivations.Binding<E>[];
  readonly matcher?: {
    readonly ops?: { readonly [op: string]: Matcher.OpEvaluator };
    readonly conditions?: { readonly custom?: { readonly [name: string]: CustomCondition.Evaluator<any> } };
    /** By-name evaluators for derivations rehydrated from JSON, the twin
     * of `conditions.custom` (derived-values.md, "Rehydrated nodes"). */
    readonly derivations?: { readonly [name: string]: Derivation.Evaluator<any> };
  };
};
```

The `derivations` evaluator table exists today (2026-10-10) as
`Matcher.Extension.derivations`, beside `ops` and `conditions.custom`, and
folds into the facet with them. `Matcher.OpEvaluator`'s context hands an
override the column (`{ column?: Column.Any }`) rather than a kind string,
so an override reads the kind, the comparator, and the encoder through
`Column` like every other surface (landed in derived-values slice 2,
2026-10-11, with `Matcher.Instance.operandColumn` beside `operandKind`).
Since 2026-12-22 the matcher also finds the definitions mounted on the
adapter by wire name (derived-values.md, "Rehydrated nodes"), so this
table is only for overriding an evaluator.

The adapter's `matcher` option narrows to `{ columns?, tables? }`, or is
renamed to say that is all it carries. Resolution is "defaults, then the
stack in mount order, then the app's `Orm.configure({ matcher })`", which
is the layering the matcher already implements for `ops`.

## First consumers

- **Duration equality on Postgres.** The portable matcher compares
  durations by written form (`P1M` is not `P30D`); Postgres compares
  intervals by magnitude, so the two are equal there. Only cross-field
  forms can differ, since Postgres normalizes within a stored field on
  write (`PT60M` reads back as `PT1H`). custom-columns.md ("What the
  temporal columns taught") records this as a per-dialect `eq` override,
  and it is the first override the kysely adapter would ship.
- **MySQL collation.** The utf8mb4 default collation is case- and
  accent-insensitive for `eq` and `like`. A MySQL adapter must mirror that
  in `ops` or preload serving returns different rows than SQL does. Today
  kysely ships no matcher extension at all ("Postgres semantics match the
  matcher's built-in defaults", kysely.ts), so the option is unused by the
  only adapter and folding it costs nothing now.
- **Third-party derivations over a JSON boundary.** derived-values.md
  resolves in-process nodes through their symbol reference and core's own
  derivations by name from a built-in table. *Closed 2026-12-22*: a
  mounted definition is found by wire name, with no entry here.

## Sequencing & testing obligations

Independent of derived-values.md except that the `derivations` table
lands with that design's step 1. Can ship before it.

- An `ops` override mounted through a plugin reaches the matcher; two
  plugins overriding the same op resolve additively with the outer one
  winning; the app's `Orm.configure` layer wins over both.
- `conditions.custom` and `derivations` overrides resolve by the same
  rule.
- The deleted `matcher?: Matcher.Extension` cases all survive the move:
  `ops`, `conditions.custom`, and the two data hooks through their
  remaining home.
- FakeAdapter's `models` option still feeds `columns` and `tables`
  unchanged.
