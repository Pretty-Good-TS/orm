# Docs, grouped by status

- **[implemented/](implemented/)** — design records of FULLY shipped
  machinery: aggregate-preloads, correlated-subqueries (its
  hydrate-and-filter compat layer is deliberately unbuilt, preserved as a
  future plugin design), inverse-associations, native-escape-hatch
  (`Condition.native` + `Condition.custom` + the opacity brand + the
  `matcher: { enabled }` setting; rung 2's core-IR form was DECLINED by
  decision, so nothing in it remains open), plugins, scalar.
- **[partially-implemented/](partially-implemented/)** — partially implemented; what shipped is
  recorded in place, and each residual names its owner:
  - [joins.md](partially-implemented/joins.md) — use-cases 1–3 shipped; 4–5 ride
    [projection](designing/projection.md).
  - [aggregation.md](partially-implemented/aggregation.md) — grains 1+3 shipped;
    grain 2 (`annotate`) is [projection](designing/projection.md)'s.
- **[designing/](designing/)** — designs awaiting build (projection, the
  Effect-first rework, concerns, typed capabilities, the eslint plugin).
  Implementation-ready or close; not started.
- **[exploration/](exploration/)** — explorations with NO decision to
  build (preloadable annotations). Deliberately standalone: nothing links
  in, so deciding against one costs nothing.
- **Root** — the two LIVING documents, not status-bound:
  [implementation-plan.md](implementation-plan.md) (the dated ledger —
  newest records at the end amend older ones) and [gaps.md](gaps.md)
  (the running gap analysis against established ORMs).

Docs move as their status headers flip — `designing/` → `partially-implemented/` →
`implemented/`; the header stays the source of truth, the directory is
the index.
