# Required scope groups: exploration record

Status: EXPLORED 2026-10-25, NOT DECIDED, NOT PLANNED. Deliberately
standalone: nothing links in except a pointer from traits.md and gaps.md,
so deciding against it costs nothing. Recorded because it is the one
declared alternative to default scopes that fits this project's rules,
and the question will come back with every soft-delete or tenancy trait.

## The problem it answers

Default scopes (`default_scope` in ActiveRecord, `paranoid` in Sequelize)
filter every query invisibly. The standing stance here is none, and the
folklore agrees: the filter leaks into associations, writes and
aggregates, and `unscoped` becomes a reflex. But the two use cases people
keep them for are real: soft delete and multi-tenancy. Without a default,
every query site must remember `.active()` or `.inTenant(t)`, and the
failure mode is silent (rows the caller did not mean to see).

## The idea

A model declares a scope group whose choice is required: the relation's
terminals are unavailable until exactly one scope of the group has been
called.

```ts
.scope({ active: ..., withDeleted: ... })
.require({ deletedness: ["active", "withDeleted"] })   // spelling undecided

Photo.where(...).all()              // refused: choose active() or withDeleted()
Photo.active().where(...).all()    // fine
```

This is "an ambiguous surface split into a required choice" applied to
queries: nothing is inferred, nothing is invisible, and there is no
`unscoped`, because the unfiltered choice is itself a named scope. The
relation type carries a phantom of unchosen groups, and the terminals
(`all`, `first`, `count`, the writes, the native anchors) are typed
against it, the `FilterRelation` precedent of absenting what is not
allowed.

## What it has to answer before it is a design

- **Includes and handles.** `photo.taggings` and `includes({ taggings })`
  on a model with a required group: the include spec must carry the
  choice (`Model.scoped(Tagging.scopes.active)`), or the handle refuses
  until chosen, or the group declares a default for inclusion. The third
  is a default scope by another name and is probably wrong.
- **Writes.** `updateAll` and `deleteAll` on a relation: same rule as
  reads. `create` has no relation; nothing to choose.
- **Traits.** A trait could declare the group over its own scopes, so
  `.with(SoftDelete)` imposes the choice on the host's queries. That is
  the attractive form and the reason this is recorded beside traits.md.
- **Existence filters and scalars.** `r.photos.some(...)` over a model
  with a group: the inner filter is a scope or a builder; whether the
  group applies inside is the same question as includes.
- **Forwarded scopes.** A chosen scope travels by name like any other;
  the annex needs nothing.

## Cost estimate

One phantom on the relation type, one conditional on each terminal, the
include-tree walk learning the group, a runtime check mirroring the type
(the relation refuses the terminal with the group named). Moderate, and
entirely additive to the relation surface.
