import { Association, Column, Model } from "../../src/index.js";

// A trait-bearing topology for the registry programs (traits.md, gate 9):
// a trait declaring an association and a scope, a polymorphic join model
// pointing back at the host, and the host applying the trait. No Temporal
// column, so each program's Database types the seam with plain scalars.
// The association and the scope live on two traits: a trait scope's refs
// are built over the trait's instance, has-many included, which reaches
// the join model's heritage and back to the host while the trait's base
// resolves (traits.test-d.ts pins that cycle).
export class Liker extends Model.trait()
  .associations(
    (Base) =>
      class extends Base {
        likes = Association.hasMany(Like, { inverse: (l) => l.liker });
      },
  )
  .base() {}

export class Popular extends Model.trait({ likesCount: Column.Int32 })
  .scope({ popular: (q) => q.where((r) => r.likesCount.gt(0)) })
  .base() {}

export class Like extends Model.define("Like", "likes", {
  id: Column.Int32.pipe(Column.generated),
  ...Column.PolymorphicRef.columns({ likerType: "type", likerId: "id" }, () => [Account]),
})
  .associations(
    (Base) =>
      class extends Base {
        liker = Association.belongsTo.polymorphic([Account]);
      },
  )
  .base() {}

export class Account extends Model.define("Account", "accounts", {
  id: Column.Int32.pipe(Column.generated),
  email: Column.String,
  ...Popular.columns,
})
  .with(Liker)
  .with(Popular)
  .base() {}
