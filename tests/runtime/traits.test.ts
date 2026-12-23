import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import Trait from "../../src/model/Trait.js";
import { SoftDelete, Sluggable, Taggable } from "../helpers/traits.js";

// Traits at runtime (traits.md): the trait base on its own, before any
// host applies it.

describe("the trait base", () => {
  test("carries the columns, the scope refs and the metadata", () => {
    expect(Object.keys(SoftDelete.columns)).toEqual(["deletedAt"]);
    expect(SoftDelete.scopes.active.scopeName).toBe("active");
    expect(SoftDelete.scopes.deleted.scopeName).toBe("deleted");
    const meta = SoftDelete[Trait.meta];
    expect(Object.keys(meta.scopeDefs)).toEqual(["active", "deleted"]);
    expect(meta.generators).toEqual([]);
    expect(Taggable[Trait.meta].layers).toHaveLength(1);
    expect(Object.keys(Sluggable[Trait.meta].defaults)).toEqual(["source"]);
    expect(Sluggable[Trait.meta].generators).toHaveLength(1);
  });

  test("a query on the trait class itself is refused: a trait has no host", () => {
    expect(() => SoftDelete.where({ deletedAt: null })).toThrow(/SoftDelete\.where: a trait has no host of its own/);
    expect(() => SoftDelete.active()).toThrow(/SoftDelete\.active: a trait has no host/);
    expect(() => SoftDelete.restoreAll()).toThrow(/SoftDelete\.deleted: a trait has no host/);
  });

  test("the chain refuses a reserved scope name, a column it does not require, and a non-function default", () => {
    expect(() => Model.trait({ a: Column.Int32 }).scope({ params: (q: unknown) => q } as never)).toThrow(/"params" on a trait collides/);
    expect(() => Model.trait({ a: Column.Int32 }).generate({ b: () => 1 } as never)).toThrow(/"b" is not one of the trait's required columns/);
    expect(() => Model.trait({ a: Column.Int32 }).params({ x: 1 } as never)).toThrow(/default for "x" is not a function/);
    expect(() => Model.trait({ params: Column.Int32 })).toThrow(/Column "params" on a trait collides/);
  });
});

import Association from "../../src/model/Association.js";
import Reflect_ from "../../src/model/Reflect.js";
import { codeSplit } from "../helpers/codeSplit.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { configureAdapter } from "../helpers/registry.js";
import { Album, Photo, Post, SluggableParams, Tagging } from "../helpers/traits.js";

const seed = () => ({
  albums: [
    { id: 1, public: true },
    { id: 2, public: false },
  ],
  photos: [
    { id: 1, album_id: 1, title: "Sunset", deleted_at: null, slug: "sunset" },
    { id: 2, album_id: 1, title: "Gone", deleted_at: "2026-01-01T00:00:00Z", slug: "gone" },
    { id: 3, album_id: 2, title: "Private", deleted_at: null, slug: "private" },
  ],
  posts: [{ id: 1, headline: "Hello World", deleted_at: null, slug: "hello-world" }],
  taggings: [
    { id: 1, label: "sky", taggable_type: "Photo", taggable_id: 1 },
    { id: 2, label: "sky", taggable_type: "Post", taggable_id: 1 },
  ],
});
const adapterFor = () => new FakeAdapter(seed(), { models: [Album, Photo, Post, Tagging] });

describe(".with at runtime", () => {
  test("a trait's scope is a host static, a ref, and chains with the host's; a trait association reflects and loads", async () => {
    const adapter = adapterFor();
    expect((await Photo.on(adapter).active().all()).map((p) => p.id)).toEqual([1, 3]);
    expect((await Photo.on(adapter).fresh().all()).map((p) => p.id)).toEqual([1]);
    expect(Photo.scopes.active.scopeName).toBe("active");
    expect(Reflect_.of(Photo).associations.get("taggings")?.kind).toBe("hasMany");
    const photo = (await Photo.on(adapter).includes({ taggings: {} }).find(1))!;
    expect(photo.taggings.map((t) => t.label)).toEqual(["sky"]);
    // the same include and polymorphic read on real SQL: tests/integration/kysely.test.ts "traits on real SQL"
    expect((await photo.taggings[0]!.taggable).constructor).toBe(Photo);
    configureAdapter(adapter);
    try {
      // the canned query is a static over the ambient adapter
      // typed at the trait's view until the generic `this` form (Model.Trait.With)
      expect((await Photo.tagged("sky").all()).map((p) => (p as unknown as Photo).id)).toEqual([1]);
    } finally {
      configureAdapter(undefined);
    }
    // a scoped preload over the trait's scope ref: the scoped access is served without a query
    const album = (await Album.on(adapter).includes({ photos: Model.scoped(Photo.scopes.active) }).find(1))!;
    adapter.calls = [];
    expect((await album.photos.active()).map((p) => p.id)).toEqual([1]);
    expect(adapter.calls).toHaveLength(0);
  });

  test("one target of a polymorphic member whose targets apply the trait", async () => {
    const adapter = adapterFor();
    const ids = (rows: readonly { readonly id: number }[]) => rows.map((t) => t.id);
    expect(ids(await Tagging.on(adapter).where((t) => t.taggable.is(Photo).some(Photo.scopes.active)).all())).toEqual([1]);
    expect(await Tagging.on(adapter).order((t) => t.id).pluck((t) => t.taggable.is(Post).headline)).toEqual([null, "Hello World"]);
    const rows = await Tagging.on(adapter)
      .includes({ taggable: Preload.is(Photo, Photo.scopes.active) })
      .order((t) => t.id)
      .all();
    adapter.calls = [];
    expect(rows[0]!.taggable.is(Photo).active()?.title).toBe("Sunset");
    expect(rows[1]!.taggable.is(Photo).active()).toBeUndefined();
    expect(adapter.calls).toHaveLength(0);
  });

  test("a trait that declares a polymorphic member: is in its scope and its static, and on its hosts", async () => {
    class Person extends Model.define("Person", "people", { id: Column.Int32, name: Column.String }).base() {}
    class Company extends Model.define("Company", "companies", { id: Column.Int32, name: Column.String }).base() {}
    class Owned extends Model.trait({
      ...Column.PolymorphicRef.columns({ ownerType: "type", ownerId: "id" }, () => [Person, Company]),
    })
      .associations(
        (Base) =>
          class extends Base {
            owner = Association.belongsTo.polymorphic([Person, Company]);
          },
      )
      // the targets do not name the hosts, so the chain may read the member
      .scope({ byPerson: (q) => (name: string) => q.where((r) => r.owner.is(Person).some((p) => p.name.eq(name))) })
      .base() {
      static byCompany(name: string): Model.Relation<Owned, {}> {
        return this.where((r) => r.owner.is(Company).some((c) => c.name.eq(name)));
      }
    }
    class Car extends Model.define("Car", "cars", { id: Column.Int32, ...Owned.columns }).with(Owned).base() {}
    const adapter = new FakeAdapter(
      {
        people: [{ id: 1, name: "Ada" }],
        companies: [{ id: 1, name: "Acme" }],
        cars: [
          { id: 1, owner_type: "Person", owner_id: 1 },
          { id: 2, owner_type: "Company", owner_id: 1 },
        ],
      },
      { models: [Person, Company, Car] },
    );
    expect((await Car.on(adapter).byPerson("Ada").all()).map((c) => c.id)).toEqual([1]);
    configureAdapter(adapter);
    try {
      expect((await Car.byCompany("Acme").all()).map((c) => (c as unknown as Car).id)).toEqual([2]);
    } finally {
      configureAdapter(undefined);
    }
    const [first, second] = await Car.on(adapter)
      .includes({ owner: [Preload.is(Person, {}), Preload.is(Company, {})] })
      .order((c) => c.id)
      .all();
    expect(first!.owner.is(Person)?.name).toBe("Ada");
    expect(first!.owner.is(Company)).toBeUndefined();
    expect(second!.owner.is(Company)?.name).toBe("Acme");
  });

  test("a trait method runs on the host record, and its writes go through", async () => {
    const adapter = adapterFor();
    const gone = (await Photo.on(adapter).find(2))!;
    expect(gone.isDeleted()).toBe(true);
    const back = await gone.restore();
    expect(back.deletedAt).toBeNull();
    expect(adapter.tables["photos"]![1]!["deleted_at"]).toBeNull();
    expect(gone instanceof SoftDelete).toBe(true);
    expect({} instanceof SoftDelete).toBe(false);
    expect([...Model.traits(Photo)]).toEqual([SoftDelete, Taggable, Sluggable]);
    expect(Model.traits(Album).size).toBe(0);
  });

  test("a trait static runs over the host and a trait generator fills the host's column with the parameters", async () => {
    const adapter = adapterFor();
    const created = await Photo.on(adapter).create({ albumId: 1, title: "New Photo" });
    expect(created.slug).toBe("new-photo");
    const post = await Post.on(adapter).create({ headline: "Breaking: Something Happened In The World Today" });
    expect(post.slug).toBe("breaking-something-happened-in-the-world");
    expect(post.slug).toHaveLength(40);
    configureAdapter(adapter);
    try {
      expect(await Photo.restoreAll()).toBe(1);
      expect(adapter.tables["photos"]![1]!["deleted_at"]).toBeNull();
    } finally {
      configureAdapter(undefined);
    }
  });

  test("a generator on a required column rides the spread column and fills it on create", async () => {
    class Coded extends Model.trait({ code: Column.String.pipe(Column.generate(() => "made")) }).base() {}
    class Coupon extends Model.define("Coupon", "coupons", { id: Column.Int32.pipe(Column.generated), ...Coded.columns })
      .with(Coded)
      .base() {}
    const adapter = new FakeAdapter({ coupons: [] }, { models: [Coupon] });
    const created = await Coupon.on(adapter).create({});
    expect(created.code).toBe("made");
  });

  test("parameters: a host static reads them during class evaluation without reflecting; the cell resolves once; both readers agree", () => {
    expect(Photo.slugLimit).toBe(80);
    expect(Post.params(Sluggable).maxLength).toBe(40);
    expect(Photo.params(Sluggable).source).toBe(Photo.params(Sluggable).source);
    let resolved = 0;
    class Counted extends Model.define("Counted", "counteds", { id: Column.Int32, title: Column.String, ...Sluggable.columns })
      .with(Sluggable, () => {
        resolved += 1;
        return { maxLength: 5 };
      })
      .base() {
      static readonly cap = this.params(Sluggable).maxLength;
    }
    expect(resolved).toBe(1);
    expect(Counted.cap).toBe(5);
    expect(Counted.params(Sluggable).maxLength).toBe(5);
    expect(resolved).toBe(1);
    // `super.params` in a trait static agrees with the host's reader
    expect(Counted.slugFor({ id: 1, title: "Hello There", slug: undefined } as never)).toBe("hello-there");
    expect(resolved).toBe(1);
  });

  test("a resolver that throws surfaces at first use, naming the trait and the host", () => {
    class Broken extends Model.define("Broken", "brokens", { id: Column.Int32, title: Column.String, ...Sluggable.columns })
      .with(Sluggable, () => {
        throw new Error("no config");
      })
      .base() {}
    expect(() => Broken.params(Sluggable)).toThrow(/parameters of trait Sluggable on model Broken failed: no config/);
  });

  test("instance fields: initialized per record and reading super.params; an arrow-function field is refused; a getter sees the host record", async () => {
    class Stamped extends Model.trait({ title: Column.String })
      .params<SluggableParams>({ source: () => (d) => d.title })
      .base() {
      cap = super.params.maxLength ?? 7;
      get shout() {
        return `${this.title.toUpperCase()}!`;
      }
    }
    class Doc extends Model.define("Doc", "docs", { id: Column.Int32, title: Column.String })
      .with(Stamped, () => ({ maxLength: 3 }))
      .base() {}
    const adapter = new FakeAdapter({ docs: [{ id: 1, title: "hi" }] });
    const doc = (await Doc.on(adapter).find(1))!;
    expect(doc.cap).toBe(3);
    expect(doc.shout).toBe("HI!");
    expect(Reflect_.of(Doc).associations.size).toBe(0);
    class Arrowed extends Model.trait({ title: Column.String }).base() {
      upper = () => this.title.toUpperCase();
    }
    class Bad extends Model.define("Bad", "bads", { id: Column.Int32, title: Column.String }).with(Arrowed).base() {}
    expect(() => Reflect_.of(Bad)).toThrow(/"upper" on trait Arrowed \(applied by model Bad\) is an arrow-function field/);
  });

  test("a #private member fails on host records (documented: use plain private)", async () => {
    class Secret extends Model.trait({ title: Column.String }).base() {
      #hidden = 1;
      reveal() {
        return this.#hidden;
      }
    }
    class Holder extends Model.define("Holder", "holders", { id: Column.Int32, title: Column.String }).with(Secret).base() {}
    const adapter = new FakeAdapter({ holders: [{ id: 1, title: "t" }] });
    const holder = (await Holder.on(adapter).find(1))!;
    expect(() => holder.reveal()).toThrow(TypeError);
  });

  test("a required column absent at runtime is refused naming trait, column and host", () => {
    expect(() => Model.define("Bare", "bares", { id: Column.Int32 }).with(SoftDelete as never)).toThrow(
      /SoftDelete requires the column "deletedAt", which model Bare does not declare/,
    );
    expect(() => Model.define("Bare", "bares", { id: Column.Int32 }).with(class {} as never)).toThrow(/not a trait class/);
  });

  test("the association declared by a trait is a step member: a body association on the host is still refused", () => {
    class Shadow extends Model.define("Shadow", "shadows", { id: Column.Int32, ...SoftDelete.columns })
      .with(Taggable)
      .base() {
      // @ts-expect-error a body association over a step's (TS2416); the runtime refuses a cast
      taggings = Association.hasMany(Tagging, { inverse: (t) => t.taggable });
    }
    expect(() => Reflect_.of(Shadow)).toThrow(/declared in the class body/);
  });
});

describe("collisions at runtime", () => {
  class Archivable extends Model.trait({ archivedAt: Column.Nullable(Column.Instant) })
    .scope({ active: (q) => q.where({ archivedAt: null }) })
    .generate({ archivedAt: () => null })
    .base() {
    isDeleted() {
      return this.archivedAt !== null;
    }
    static restoreAll() {
      return "archivable";
    }
  }
  const columns = { id: Column.Int32.pipe(Column.generated), ...SoftDelete.columns, ...Archivable.columns };

  test("the pending value's steps throw naming the collisions; override lets the later trait win", async () => {
    // the type refuses both already (traits.test-d.ts); the runtime is the backstop for a cast
    const pending = Model.define("Doc", "docs", columns).with(SoftDelete).with(Archivable) as unknown as {
      base: () => unknown;
      override: (pick: (a: { isDeleted: unknown }) => unknown[]) => unknown;
    };
    expect(() => pending.base()).toThrow(/collides with an earlier layer on member "isDeleted", scope "active", static "restoreAll"/);
    expect(() => pending.override((a) => [a.isDeleted])).toThrow(/leaves scope:active, static:restoreAll unresolved/);
    class Doc extends Model.define("Doc", "docs", columns)
      .with(SoftDelete)
      .with(Archivable)
      .override((a) => [a.isDeleted, a.scopes.active, a.statics.restoreAll])
      .base() {}
    const adapter = new FakeAdapter({ docs: [{ id: 1, deleted_at: "2026-01-01T00:00:00Z", archived_at: null }] });
    const doc = (await Doc.on(adapter).find(1))!;
    // the later trait's method and static run
    expect(doc.isDeleted()).toBe(false);
    expect(Doc.restoreAll()).toBe("archivable");
    // the later trait's scope replaced the earlier one
    expect((await Doc.on(adapter).active().all()).map((d) => d.id)).toEqual([1]);
    expect([...Model.traits(Doc)]).toEqual([SoftDelete, Archivable]);
  });

  test("a host scope with the override option replaces the trait's for the trait's own code too", async () => {
    class Doc extends Model.define("Doc", "docs", columns)
      .with(SoftDelete)
      .scope({ deleted: Model.scope((q) => q.where({ id: 999 }), { override: true }) })
      .base() {}
    const adapter = new FakeAdapter({ docs: [{ id: 1, deleted_at: "2026-01-01T00:00:00Z", archived_at: null }] });
    // SoftDelete.restoreAll uses this.deleted(): the host's definition now
    expect(await Doc.on(adapter).deleted().count()).toBe(0);
    expect(() => Model.define("Doc", "docs", columns).with(SoftDelete).scope({ deleted: (q: unknown) => q } as never)).toThrow(
      /Scope "deleted" on model Doc is already declared, by an earlier \.scope block or an applied trait/,
    );
  });

  test("an overridden generator drops the earlier one entirely", async () => {
    let earlier = 0;
    class Stamping extends Model.trait({ archivedAt: Column.Nullable(Column.Instant) })
      .generate({
        archivedAt: () => {
          earlier += 1;
          return null;
        },
      })
      .base() {}
    class Doc extends Model.define("Doc", "docs", columns)
      .with(Stamping)
      .generate({ archivedAt: Model.generate(() => Temporal.Instant.from("2026-02-02T00:00:00Z"), { override: true }) })
      .base() {}
    const adapter = new FakeAdapter({ docs: [] });
    const made = await Doc.on(adapter).create({ deletedAt: null });
    expect(made.archivedAt?.toString()).toBe("2026-02-02T00:00:00Z");
    expect(earlier).toBe(0);
    expect(() => Model.define("Doc", "docs", columns).with(Stamping).generate({ archivedAt: () => null } as never)).toThrow(
      /"archivedAt" is already generated by an earlier block/,
    );
  });

  test("a host static colliding with a trait static is refused at reflection, naming both", () => {
    // the compiler refuses it first (TS2417 at the class, TS4114 at the member); the runtime catches a cast
    // @ts-expect-error TS2417
    class Doc extends Model.define("Doc", "docs", columns).with(SoftDelete).base() {
      // @ts-expect-error TS4114
      static restoreAll() {
        return "host";
      }
    }
    expect(() => Reflect_.of(Doc)).toThrow(/static "restoreAll" on model Doc is also declared by an applied trait/);
  });

  test("a trait member named like a host column is refused at .with", () => {
    class Titled extends Model.trait().base() {
      title() {
        return "t";
      }
    }
    expect(() => Model.define("Doc", "docs", { id: Column.Int32, title: Column.String }).with(Titled as never)).toThrow(
      /"title" on trait Titled is named like a column of model Doc/,
    );
  });
});

describe("composition at runtime", () => {
  // A trait composing two others, one of them with a hook block and a
  // generator, and overriding a composed member (traits.md "Composition").
  let audited = 0;
  let stamped = 0;
  class Audited extends Model.trait({ auditedAt: Column.Nullable(Column.Instant) })
    .generate({
      auditedAt: () => {
        stamped += 1;
        return null;
      },
    })
    .hooks({
      beforeCreate: () => {
        audited += 1;
      },
    })
    .base() {
    audit() {
      return "audited";
    }
  }
  let restored = 0;
  class Publishable extends Model.trait({ publishedAt: Column.Nullable(Column.Instant) })
    .with(SoftDelete)
    .with(Audited)
    .scope({ published: (q) => q.active().where((r) => r.publishedAt.isNotNull()) })
    .base() {
    override restore() {
      restored += 1;
      return super.restore();
    }
    isLive() {
      return !this.isDeleted() && this.publishedAt !== null;
    }
  }
  const columns = { id: Column.Int32.pipe(Column.generated), ...Publishable.columns };
  const rows = () => ({
    articles: [
      { id: 1, deleted_at: null, published_at: "2026-01-01T00:00:00Z", audited_at: null },
      { id: 2, deleted_at: "2026-01-01T00:00:00Z", published_at: "2026-01-01T00:00:00Z", audited_at: null },
      { id: 3, deleted_at: null, published_at: null, audited_at: null },
    ],
  });

  test("the composing trait carries the composed ones' columns, scopes, members, statics, hooks and generators", async () => {
    expect(Object.keys(Publishable.columns).sort()).toEqual(["auditedAt", "deletedAt", "publishedAt"]);
    expect(Publishable[Trait.meta].composed).toEqual([SoftDelete, Audited]);
    class Article extends Model.define("Article", "articles", columns).with(Publishable).base() {}
    expect([...Model.traits(Article)]).toEqual([SoftDelete, Audited, Publishable]);
    const adapter = new FakeAdapter(rows());
    expect((await Article.on(adapter).published().all()).map((a) => a.id)).toEqual([1]);
    expect((await Article.on(adapter).active().all()).map((a) => a.id)).toEqual([1, 3]);
    const one = (await Article.on(adapter).find(1))!;
    expect(one.isLive()).toBe(true);
    expect(one.audit()).toBe("audited");
    expect(one instanceof SoftDelete).toBe(true);
    expect(one instanceof Publishable).toBe(true);
    audited = 0;
    stamped = 0;
    restored = 0;
    await Article.on(adapter).create({ deletedAt: null, publishedAt: null });
    expect(audited).toBe(1);
    expect(stamped).toBe(1);
    // the override runs, then the composed trait's
    const two = (await Article.on(adapter).find(2))!;
    await two.restore();
    expect(restored).toBe(1);
    expect((await Article.on(adapter).deleted().count())).toBe(0);
  });

  test("a host applying the composed traits too, in either order, gets each once with no self-collision", async () => {
    class ComposedFirst extends Model.define("Article", "articles", columns).with(SoftDelete).with(Audited).with(Publishable).base() {}
    class ComposerFirst extends Model.define("Article", "articles", columns).with(Publishable).with(SoftDelete).with(Audited).base() {}
    for (const Article of [ComposedFirst, ComposerFirst]) {
      expect([...Model.traits(Article)]).toEqual([SoftDelete, Audited, Publishable]);
      const adapter = new FakeAdapter(rows());
      audited = 0;
      stamped = 0;
      const made = await Article.on(adapter).create({ deletedAt: null, publishedAt: null });
      expect(audited).toBe(1);
      expect(stamped).toBe(1);
      expect(made.isLive()).toBe(false);
      expect(made.audit()).toBe("audited");
      expect((await Article.on(adapter).published().all()).map((a) => a.id)).toEqual([1]);
      // the member is installed once: the override is the one on the prototype chain
      let hits = 0;
      for (let proto = Object.getPrototypeOf(made); proto !== null; proto = Object.getPrototypeOf(proto))
        if (Object.hasOwn(proto, "isDeleted")) hits += 1;
      expect(hits).toBe(1);
    }
  });
});

describe("code-split targets inside a trait", () => {
  // The babel transform's output inside a trait's `.associations`: the
  // target is a promise thunk, resolved at reflection, its checks run on
  // the first load (traits.md, review focus 5).
  const rows = () => ({
    split_hosts: [{ id: 1 }],
    split_taggings: [
      { id: 1, host_id: 1 },
      { id: 2, host_id: 1 },
    ],
  });

  test("a trait has-many over a split target loads through include and the lazy handle", async () => {
    class Tagged extends Model.trait()
      .associations(
        (Base) =>
          class extends Base {
            taggings = Association.hasMany(codeSplit(SplitTagging), { inverse: (t) => t.host });
          },
      )
      .base() {}
    class SplitHost extends Model.define("SplitHost", "split_hosts", { id: Column.Int32 }).with(Tagged).base() {}
    class SplitTagging extends Model.define("SplitTagging", "split_taggings", {
      id: Column.Int32,
      hostId: Column.Int32.pipe(Column.foreignKey(() => SplitHost)),
    })
      .associations(
        (Base) =>
          class extends Base {
            host = Association.belongsTo(codeSplit(SplitHost));
          },
      )
      .base() {}
    const adapter = new FakeAdapter(rows());
    const loaded = (await SplitHost.on(adapter).includes({ taggings: {} }).find(1))!;
    expect(loaded.taggings.map((t) => t.id)).toEqual([1, 2]);
    expect((await loaded.taggings[0]!.host).id).toBe(1);
    const bare = (await SplitHost.on(adapter).find(1))!;
    expect((await bare.taggings).map((t) => t.id)).toEqual([1, 2]);
  });

  test("a stale inverse behind a split target is refused on the first load; a stale tag on the first reflection after its import lands", async () => {
    class Tagged extends Model.trait()
      .associations(
        (Base) =>
          class extends Base {
            // @ts-expect-error `nope` is not a member of the target
            taggings = Association.hasMany(codeSplit(SplitTagging), { inverse: (t) => t.nope });
          },
      )
      .base() {}
    class SplitHost extends Model.define("SplitHost", "split_hosts", { id: Column.Int32 }).with(Tagged).base() {}
    class SplitTagging extends Model.define("SplitTagging", "split_taggings", {
      id: Column.Int32,
      hostId: Column.Int32.pipe(Column.foreignKey(() => SplitHost)),
    })
      .associations(
        (Base) =>
          class extends Base {
            host = Association.belongsTo(codeSplit(SplitHost));
          },
      )
      .base() {}
    const adapter = new FakeAdapter(rows());
    await expect(SplitHost.on(adapter).includes({ taggings: {} }).find(1)).rejects.toThrow(
      /"taggings" on SplitHost: inverse names "nope", which is not an association member of SplitTagging/,
    );
    // the tag check on the child's side: the foreign key names another model
    class Other extends Model.define("Other", "others", { id: Column.Int32 }).base() {}
    class Mistagged extends Model.trait()
      .associations(
        (Base) =>
          class extends Base {
            taggings = Association.hasMany(codeSplit(WrongTagging), { inverse: (t) => t.host });
          },
      )
      .base() {}
    class WrongHost extends Model.define("WrongHost", "split_hosts", { id: Column.Int32 }).with(Mistagged).base() {}
    class WrongTagging extends Model.define("WrongTagging", "split_taggings", {
      id: Column.Int32,
      hostId: Column.Int32.pipe(Column.foreignKey(() => Other)),
    })
      .associations(
        (Base) =>
          class extends Base {
            // @ts-expect-error the key is tagged with Other
            host = Association.belongsTo(codeSplit(WrongHost), { foreignKey: () => this.hostId });
          },
      )
      .base() {}
    // reflection starts no import: the load that lands it passes, and
    // every reflection after it refuses (the deferred check, Reflect.ts)
    const loaded = (await WrongHost.on(adapter).includes({ taggings: {} }).find(1))!;
    await loaded.taggings[0]!.host;
    expect(() => loaded.taggings[0]!.host).toThrow(/tagged \[Other\.id\].*wrong or stale/);
    await expect(WrongHost.on(adapter).includes({ taggings: {} }).find(1)).rejects.toThrow(/wrong or stale/);
  });
});

describe("review fixes: composition parameters, body hooks, composed members, messages", () => {
  interface StampParams extends Model.Trait.Params {
    readonly prefix?: string;
  }
  class Stamped extends Model.trait({ stamp: Column.String })
    .params<StampParams>({})
    .scope({ stamped: (q, { prefix }) => q.where({ stamp: prefix ?? "none" }) })
    .generate({ stamp: (draft, q, { prefix }) => prefix ?? "none" })
    .base() {}
  class Composer extends Model.trait().with(Stamped, () => ({ prefix: "composer" })).base() {}
  const columns = { id: Column.Int32.pipe(Column.generated), ...Stamped.columns };
  const rows = () => ({ clips: [{ id: 1, stamp: "composer" }, { id: 2, stamp: "host" }, { id: 3, stamp: "direct" }] });

  test("a parameterized trait reached through a composing trait runs its scope and generator over its own cell, the composer's resolver applied", async () => {
    class Clip extends Model.define("Clip", "clips", columns).with(Composer).base() {}
    const adapter = new FakeAdapter(rows());
    expect((await Clip.on(adapter).stamped().all()).map((c) => c.id)).toEqual([1]);
    expect((await Clip.on(adapter).create({})).stamp).toBe("composer");
    expect(Clip.params(Stamped)).toEqual({ prefix: "composer" });
  });

  test("the host's own resolver for a composed trait wins over the composer's, in either order", async () => {
    class After extends Model.define("Clip", "clips", columns)
      .with(Composer)
      .with(Stamped, () => ({ prefix: "host" }))
      .base() {}
    class Before extends Model.define("Clip", "clips", columns)
      .with(Stamped, () => ({ prefix: "direct" }))
      .with(Composer)
      .base() {}
    const after = new FakeAdapter(rows());
    expect((await After.on(after).stamped().all()).map((c) => c.id)).toEqual([2]);
    expect((await After.on(after).create({})).stamp).toBe("host");
    const before = new FakeAdapter(rows());
    expect((await Before.on(before).stamped().all()).map((c) => c.id)).toEqual([3]);
    expect((await Before.on(before).create({})).stamp).toBe("direct");
  });

  test("record.params answers on a one-trait host and is refused as ambiguous on a host applying several", async () => {
    class One extends Model.define("Clip", "clips", columns).with(Stamped, () => ({ prefix: "one" })).base() {}
    class Two extends Model.define("Clip", "clips", { ...columns, ...SoftDelete.columns }).with(Stamped).with(SoftDelete).base() {}
    const adapter = new FakeAdapter({ clips: [{ id: 1, stamp: "one", deleted_at: null }] });
    expect((await One.on(adapter).find(1))!.params).toEqual({ prefix: "one" });
    const two = (await Two.on(adapter).find(1))!;
    expect(() => two.params).toThrow(/record\.params is ambiguous on model Clip, which applies 2 traits.*Clip\.params\(T\)/);
  });

  test("a composed trait's member named like a host column is refused at .with, naming the owning trait", () => {
    class Titled extends Model.trait().base() {
      title() {
        return "t";
      }
    }
    class Via extends Model.trait().with(Titled).base() {}
    expect(() => Model.define("Doc", "docs", { id: Column.Int32, title: Column.String }).with(Via as never)).toThrow(
      /"title" on trait Titled \(composed by Via\) is named like a column of model Doc/,
    );
  });

  test("a host scope redeclared by a later host block is refused with a message naming both homes", () => {
    expect(() =>
      Model.define("Doc", "docs", { id: Column.Int32 })
        .scope({ recent: (q) => q.where({ id: 1 }) })
        .scope({ recent: (q: unknown) => q } as never),
    ).toThrow(/Scope "recent" on model Doc is already declared, by an earlier \.scope block or an applied trait; mark the later definition/);
  });

  test("the pending value's collisions are the colliding names", () => {
    class Archivable extends Model.trait({ archivedAt: Column.Nullable(Column.Instant) })
      .scope({ active: (q) => q.where({ archivedAt: null }) })
      .base() {
      isDeleted() {
        return this.archivedAt !== null;
      }
      static restoreAll() {
        return "archivable";
      }
    }
    const pending = Model.define("Doc", "docs", { id: Column.Int32, ...SoftDelete.columns, ...Archivable.columns })
      .with(SoftDelete)
      .with(Archivable);
    expect(pending.collisions).toEqual(["isDeleted", "active", "restoreAll"]);
  });
});
