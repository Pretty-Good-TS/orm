import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

// The trait fixtures (traits.md "One vocabulary"): a soft delete with
// scopes and verbs, a polymorphic has-many with a scope through it, a
// parameterized generator, and a member requirement. The hosts applying
// them live below the join model they share.

export class SoftDelete extends Model.trait({ deletedAt: Column.Nullable(Column.Instant) })
  .scope({
    active: (q) => q.where({ deletedAt: null }),
    deleted: (q) => q.where((r) => r.deletedAt.isNotNull()),
  })
  .base() {
  isDeleted() {
    return this.deletedAt !== null;
  }
  restore() {
    return Model.record<SoftDelete>(this).update({ deletedAt: null });
  }
  static restoreAll() {
    return this.deleted().updateAll({ deletedAt: null });
  }
}

// A scope through the trait's own has-many (`q.where((r) => r.taggings.some(...))`)
// cannot be written in the chain: the join model's heritage names the hosts,
// and reading the member there cycles (traits.test-d.ts pins it). The
// canned query is a static with an annotated return type, so its body is
// checked after every base resolved (the statics copy onto the host's
// type, which reads their declared types in the host's heritage).
export class Taggable extends Model.trait()
  .associations(
    (Base) =>
      class extends Base {
        taggings = Association.hasMany(Tagging, { inverse: (t) => t.taggable });
      },
  )
  .base() {
  static tagged(label: string): Model.Relation<Taggable, {}> {
    return this.where((r) => r.taggings.some((t) => t.label.eq(label)));
  }
}

export interface SluggableParams extends Model.Trait.Params {
  readonly source: Model.Trait.Defaulted<
    (draft: Model.Draft.Columns<Model.Trait.Instance<this["host"]>>) => string,
    Model.Trait.Needs<{ readonly title: string }>
  >;
  readonly maxLength?: number;
}

export const slugify = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "-");

export class Sluggable extends Model.trait({ slug: Column.String })
  .params<SluggableParams>({ source: () => (draft) => draft.title })
  .generate({ slug: (draft, q, { source, maxLength }) => slugify(source(draft)).slice(0, maxLength ?? 80) })
  .base() {
  static slugFor(draft: Model.Draft<Sluggable>) {
    return slugify(super.params.source(draft));
  }
}

export abstract class Purchasable extends Model.trait({
  promoCode: Column.Nullable(Column.String),
})
  .extends<Purchasable.Abstract>()
  .scope({ discounted: (q) => q.where((r) => r.promoCode.isNotNull()) })
  .base() {
  coveredByVoucher() {
    return this.totalPriceCents() === 0;
  }
}
export namespace Purchasable {
  export abstract class Abstract {
    abstract totalPriceCents(): number;
  }
}

export class Tagging extends Model.define("Tagging", "taggings", {
  id: Column.Int32.pipe(Column.generated),
  label: Column.String,
  ...Column.PolymorphicRef.columns({ taggableType: "type", taggableId: "id" }, () => [Photo, Post]),
})
  .associations(
    (Base) =>
      class extends Base {
        taggable = Association.belongsTo.polymorphic([Photo, Post]);
      },
  )
  .base() {}

export class Album extends Model.define("Album", "albums", {
  id: Column.Int32.pipe(Column.generated),
  public: Column.Boolean,
})
  .associations(
    (Base) =>
      class extends Base {
        photos = Association.hasMany(Photo, { inverse: (p) => p.album });
      },
  )
  .base() {}

export class Photo extends Model.define("Photo", "photos", {
  id: Column.Int32.pipe(Column.generated),
  albumId: Column.Int32.pipe(Column.foreignKey(() => Album)),
  title: Column.String,
  ...SoftDelete.columns,
  ...Sluggable.columns,
})
  .associations(
    (Base) =>
      class extends Base {
        album = Association.belongsTo(Album);
      },
  )
  .with(SoftDelete)
  .with(Taggable)
  // `title` is found by convention: no resolver
  .with(Sluggable)
  .scope({ fresh: (q) => q.active().where((p) => p.album.some((a) => a.public.eq(true))) })
  .base() {
  static slugLimit = this.params(Sluggable).maxLength ?? 80;
}

export class Post extends Model.define("Post", "posts", {
  id: Column.Int32.pipe(Column.generated),
  headline: Column.String,
  ...SoftDelete.columns,
  ...Sluggable.columns,
})
  .with(SoftDelete)
  .with(Taggable)
  // no `title`: the slot is owed, and the resolver reads the host's own column
  .with(Sluggable, (host) => ({ source: (d) => d.headline, maxLength: 40 }))
  .base() {}
