import { describe, expectTypeOf, test } from "vitest";
import { Effect, Schema } from "effect";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { Photo, Purchasable, SluggableParams, SoftDelete, Sluggable, Taggable } from "../helpers/traits.js";

// The trait chain on its own (traits.md "One vocabulary"): a model without
// a name or a table, whose body sees the columns and the hook phantom,
// whose scopes see its own associations, whose parameters are declared
// once as an interface over the host, and whose member requirements are
// native `abstract` bound by `.extends`.

describe("the trait chain", () => {
  test("the body's `this` is the columns plus the hook phantom", () => {
    const soft = null as unknown as SoftDelete;
    expectTypeOf(soft.deletedAt).toEqualTypeOf<Column.Branded<Temporal.Instant, "instant"> | null>();
    expectTypeOf(soft.isDeleted()).toEqualTypeOf<boolean>();
    // Model.record<SoftDelete>(this).update(...) typechecks in the body (restore above)
    expectTypeOf(soft.restore).toBeFunction();
    expectTypeOf(SoftDelete.columns).toHaveProperty("deletedAt");
    expectTypeOf(SoftDelete.scopes.active.scopeName).toEqualTypeOf<"active">();
  });

  test("a query through the trait's own has-many is a static, since a scope through it cycles", () => {
    // the static's body is checked after every base resolved
    expectTypeOf(Taggable.tagged).toBeFunction();
    // the chain form: the join model's heritage names the hosts, and the
    // scope reads the has-many while the trait's base resolves
    // @ts-expect-error TS2506: the trait's base reads the join model, whose base reads the host, whose base applies the trait
    class Likeable extends Model.trait()
      .associations(
        (Base) =>
          class extends Base {
            // @ts-expect-error TS7022: referenced in its own initializer through the scope below
            likes = Association.hasMany(Like, { inverse: (l) => l.likeable });
          },
      )
      // @ts-expect-error the has-many is read while the base resolves
      .scope({ liked: (q) => q.where((r) => r.likes.some()) })
      .base() {}
    // @ts-expect-error TS2506: Like's heritage names Song, whose heritage applies Likeable
    class Like extends Model.define("Like", "likes", {
      id: Column.Int32.pipe(Column.generated),
      // @ts-expect-error TS7024: the thunk's return is read while Song's base resolves
      ...Column.PolymorphicRef.columns({ likeableType: "type", likeableId: "id" }, () => [Song]),
    })
      .associations(
        (Base) =>
          class extends Base {
            likeable = Association.belongsTo.polymorphic([Song]);
          },
      )
      .base() {}
    // @ts-expect-error TS2506
    class Song extends Model.define("Song", "songs", { id: Column.Int32.pipe(Column.generated) }).with(Likeable).base() {}
    void Likeable;
    void Like;
    void Song;
  });

  test(".params takes exactly one default per Defaulted slot, typed over its bound and the trait", () => {
    void Model.trait({ slug: Column.String })
      // @ts-expect-error `source` has a default to declare
      .params<SluggableParams>({});
    void Model.trait({ slug: Column.String })
      // @ts-expect-error `maxLength` has no bound, so no default
      .params<SluggableParams>({ source: () => (d) => d.title, maxLength: () => 3 });
    void Model.trait({ slug: Column.String }).params<SluggableParams>({
      // @ts-expect-error the default reads inside its bound: `headline` is not there
      source: () => (d) => d.headline,
    });
    void Model.trait({ slug: Column.String }).params<SluggableParams>({
      // the bound and the trait's own columns are both readable
      source: () => (d) => `${d.title}-${d.slug}`,
    });
  });

  test(".extends binds the requirement: the body calls it typed, and the trait is abstract", () => {
    const purchasable = null as unknown as Purchasable;
    expectTypeOf(purchasable.totalPriceCents()).toEqualTypeOf<number>();
    expectTypeOf(purchasable.coveredByVoucher()).toEqualTypeOf<boolean>();
    // @ts-expect-error an abstract class cannot be instantiated
    new Purchasable();
  });

  test("generate and hooks bodies receive the parameters as the trailing argument", () => {
    void Model.trait({ slug: Column.String })
      .params<SluggableParams>({ source: () => (d) => d.title })
      .generate({ slug: (draft, q, params) => params.source(draft).slice(0, params.maxLength) })
      .hooks({
        beforeCreate: (draft, { tx }, params) => {
          void tx;
          void params.maxLength;
          return draft.patch({ slug: "x" });
        },
      })
      .scope({ short: (q, params) => q.where((r) => r.slug.like(`%${params.maxLength}`)) });
    expectTypeOf(Sluggable.slugFor).toBeFunction();
  });

  test("a trait built per type parameter generates its generic column, checked against that type", async () => {
    // the consumer's public-id trait: the prefix is part of the column's type
    const prefixed = <const Prefix extends string>(prefix: Prefix) => {
      const is = (value: unknown): value is `${Prefix}${string}` =>
        typeof value === "string" && value.startsWith(prefix);
      const code = Column.String.pipe(
        Column.decodeTo(Schema.declare(is), {
          decode: (text) => {
            if (is(text)) return text;
            throw new Error("unprefixed");
          },
          encode: (id) => id,
        }),
      );
      void Model.trait({ code })
        // @ts-expect-error a plain string is not the prefixed type
        .generate({ code: (): string => "abc" });
      void Model.trait({ code })
        // @ts-expect-error an Effect of a plain string is not the prefixed type
        .generate({ code: () => Effect.succeed<string>("abc") });
      return class Prefixed extends Model.trait({ code })
        .generate({ code: (): `${Prefix}${string}` => `${prefix}abc` })
        .base() {};
    };
    const Effectful = <const Prefix extends string>(prefix: Prefix) =>
      Model.trait({ code: Column.Literal(prefix) }).generate({ code: () => Effect.succeed(prefix) }).base();
    void Effectful;
    const Coded = prefixed("c_");
    class Thing extends Model.define("Thing", "things", { id: Column.Int32.pipe(Column.generated), ...Coded.columns })
      .with(Coded)
      .base() {}
    expectTypeOf<Column.IsGenerate<Thing["code"]>>().toEqualTypeOf<true>();
    expectTypeOf<Model.Values<Thing>["code"]>().toEqualTypeOf<`c_${string}` | undefined>();
    const thing = await Thing.create({});
    expectTypeOf(thing.code).toExtend<`c_${string}`>();
  });

  test("the chain order is fixed for the first four steps", () => {
    // @ts-expect-error `.params` precedes `.associations`
    void Model.trait().associations((Base) => class extends Base {}).params<SluggableParams>({ source: () => (d) => d.title });
    // @ts-expect-error `.extends` precedes `.associations`
    void Model.trait().associations((Base) => class extends Base {}).extends<Purchasable.Abstract>();
    // @ts-expect-error `.associations` precedes `.scope`
    void Model.trait().scope({ all: (q) => q }).associations((Base) => class extends Base {});
  });
});

describe(".with", () => {
  test("required columns: missing refused naming the key, a different constructor refused, the spread accepted", () => {
    // the refusal is a type where the chain would be: the next step reads it
    void Model.define("NoColumn", "no_columns", { id: Column.Int32 })
      .with(SoftDelete)
      // @ts-expect-error `deletedAt` is required by SoftDelete and the host does not declare it
      .base();
    void Model.define("WrongColumn", "wrong_columns", { id: Column.Int32, deletedAt: Column.String })
      .with(SoftDelete)
      // @ts-expect-error `deletedAt` is declared with a different constructor
      .base();
    void Model.define("Spread", "spreads", { id: Column.Int32, ...SoftDelete.columns }).with(SoftDelete).base();
    // a hand-listed key with the same constructor is as good as the spread
    void Model.define("Listed", "listeds", { id: Column.Int32, deletedAt: Column.Nullable(Column.Instant) }).with(SoftDelete).base();
  });

  test("parameters: a slot met by convention needs no resolver, an owed slot requires one, typed over the host", () => {
    const sluggable = (columns: { title: typeof Column.String }) =>
      Model.define("Titled", "titleds", { id: Column.Int32, slug: Column.String, ...columns });
    void sluggable({ title: Column.String }).with(Sluggable).base();
    void Model.define("Headlined", "headlineds", { id: Column.Int32, slug: Column.String, headline: Column.String })
      // @ts-expect-error `source` is owed: the host has no `title`
      .with(Sluggable);
    void Model.define("Headlined", "headlineds", { id: Column.Int32, slug: Column.String, headline: Column.String })
      .with(Sluggable, (host) => {
        // the resolver's host is the chain's class: its instance and statics are real
        void host.where({ headline: "h" });
        return { source: (d) => d.headline };
      })
      .base();
    void Model.define("Headlined", "headlineds", { id: Column.Int32, slug: Column.String, headline: Column.String })
      // @ts-expect-error a column the host lacks is refused at the property
      .with(Sluggable, () => ({ source: (d) => d.nope }));
    // a declared-optional slot stays optional whatever the host
    expectTypeOf(Photo.slugLimit).toEqualTypeOf<number>();
    expectTypeOf(Photo.params(Sluggable).maxLength).toEqualTypeOf<number | undefined>();
  });

  test("after .with, host scopes chain the trait's and see its associations; trait members are on host records", async () => {
    expectTypeOf(Photo.fresh).toBeFunction();
    void Photo.active().where((p) => p.taggings.some((t) => t.label.eq("y")));
    expectTypeOf(Photo.tagged("x")).not.toBeAny();
    const photo = (await Photo.first())!;
    expectTypeOf(photo.isDeleted()).toEqualTypeOf<boolean>();
    expectTypeOf(photo.deletedAt).toEqualTypeOf<Photo["deletedAt"]>();
    void photo.restore();
    void photo.taggings.count();
    expectTypeOf(Photo.scopes.active.scopeName).toEqualTypeOf<"active">();
    expectTypeOf(SoftDelete.restoreAll).toBeFunction();
    expectTypeOf(Photo.restoreAll).toBeFunction();
    // the chain order: no `.associations` after `.with`
    void Model.define("Late", "lates", { id: Column.Int32, ...SoftDelete.columns })
      .with(SoftDelete)
      // @ts-expect-error the fixed steps precede the free ones
      .associations(() => class {});
  });
});

abstract class Refundable extends Model.trait({ refunded: Column.Boolean })
  .extends<Refundable.Abstract>()
  .base() {
  refund() {
    return this.totalPriceCents();
  }
}
namespace Refundable {
  export abstract class Abstract {
    abstract totalPriceCents(): number;
  }
}

describe(".extends: member requirements", () => {
  test("a host omitting the member is refused at its own declaration; implementing needs no override; a wrong signature is refused", () => {
    // @ts-expect-error TS2654: `totalPriceCents` is not implemented
    class Missing extends Model.define("Missing", "missings", { id: Column.Int32, ...Purchasable.columns })
      .with(Purchasable)
      .base() {}
    class Priced extends Model.define("Priced", "priceds", { id: Column.Int32, cents: Column.Int32, ...Purchasable.columns })
      .with(Purchasable)
      .base() {
      totalPriceCents() {
        return this.cents;
      }
    }
    class Wrong extends Model.define("Wrong", "wrongs", { id: Column.Int32, ...Purchasable.columns })
      .with(Purchasable)
      .base() {
      // @ts-expect-error TS2416: the requirement returns a number
      totalPriceCents() {
        return "free";
      }
    }
    void Missing;
    void Wrong;
    const priced = null as unknown as Priced;
    expectTypeOf(priced.coveredByVoucher()).toEqualTypeOf<boolean>();
    expectTypeOf(priced.totalPriceCents()).toExtend<number>();
  });

  test("two independent traits requiring one member are refused at the host's declaration (the fork)", () => {
    // @ts-expect-error TS2515: both traits require `totalPriceCents`
    class Twice extends Model.define("Twice", "twices", { id: Column.Int32, ...Purchasable.columns, ...Refundable.columns })
      .with(Purchasable)
      .with(Refundable)
      .base() {}
    void Twice;
  });

  test("a provider trait satisfies the requirement in either order, with no override and no collision", () => {
    class Priced extends Model.trait({ cents: Column.Int32 }).base() {
      totalPriceCents() {
        return this.cents;
      }
    }
    class After extends Model.define("After", "afters", { id: Column.Int32, ...Purchasable.columns, ...Priced.columns })
      .with(Purchasable)
      .with(Priced)
      .base() {}
    class Before extends Model.define("Before", "befores", { id: Column.Int32, ...Purchasable.columns, ...Priced.columns })
      .with(Priced)
      .with(Purchasable)
      .base() {}
    expectTypeOf(null as unknown as After).toHaveProperty("totalPriceCents");
    expectTypeOf(null as unknown as Before).toHaveProperty("totalPriceCents");
    // a narrower provision is refused in the right direction either way
    class Narrow extends Model.trait({ cents: Column.Int32 }).base() {
      totalPriceCents(): 0 {
        return 0;
      }
    }
    void Model.define("NarrowAfter", "narrows", { id: Column.Int32, ...Purchasable.columns, ...Narrow.columns })
      .with(Purchasable)
      .with(Narrow)
      .base();
  });
});

describe("collisions", () => {
  class Archivable extends Model.trait({ archivedAt: Column.Nullable(Column.Instant) })
    .scope({ active: (q) => q.where({ archivedAt: null }) })
    .base() {
    isDeleted() {
      return this.archivedAt !== null;
    }
    static restoreAll() {
      return 0;
    }
  }
  const host = () =>
    Model.define("Doc", "docs", { id: Column.Int32, ...SoftDelete.columns, ...Archivable.columns }).with(SoftDelete);

  test("no collision returns the chain; a collision returns the pending value naming them, whose only member is override", () => {
    expectTypeOf(host().with(Taggable).base).toBeFunction();
    const pending = host().with(Archivable);
    expectTypeOf(pending.collisions).toEqualTypeOf<readonly ("isDeleted" | "active" | "restoreAll")[]>();
    // @ts-expect-error the pending value has no `.scope`: the cure is `.override`
    pending.scope({ x: (q) => q });
    // @ts-expect-error nor `.base`
    pending.base();
  });

  test("listing every collision returns the chain; leaving one out is refused; a narrower parameter is refused at the member", () => {
    class Doc extends host()
      .with(Archivable)
      .override((a) => [a.isDeleted, a.scopes.active, a.statics.restoreAll])
      .base() {}
    const doc = null as unknown as Doc;
    // callers resolve to the winner (the later trait)
    expectTypeOf(doc.isDeleted()).toEqualTypeOf<boolean>();
    expectTypeOf(Doc.restoreAll()).toEqualTypeOf<number>();
    void host()
      .with(Archivable)
      // @ts-expect-error `active` and `restoreAll` are unresolved
      .override((a) => [a.isDeleted]);
    class Narrow extends Model.trait({ archivedAt: Column.Nullable(Column.Instant) }).base() {
      isDeleted(strict: true) {
        return strict;
      }
    }
    void host()
      .with(Narrow)
      // @ts-expect-error a narrower parameter is not a valid override, compared as function types
      .override((a) => [a.isDeleted]);
  });

  test("a host override of a trait method needs `override` and reaches the trait through `super`", () => {
    class Marked extends host().base() {
      override isDeleted() {
        return super.isDeleted() || false;
      }
    }
    class Unmarked extends host().base() {
      // @ts-expect-error noImplicitOverride: the trait declared it
      isDeleted() {
        return false;
      }
    }
    void Marked;
    void Unmarked;
  });

  test("a composed trait's member named like a host column is refused at .with", () => {
    class Titled extends Model.trait().base() {
      title() {
        return "t";
      }
    }
    class Via extends Model.trait().with(Titled).base() {}
    void Model.define("Doc", "docs", { id: Column.Int32, title: Column.String })
      .with(Via)
      // @ts-expect-error the refusal names the composed member over the column
      .base();
  });

  test("a host scope or generator colliding with a trait's is refused, and accepted with the override option", () => {
    void host()
      // @ts-expect-error `active` is SoftDelete's: mark the host's own with { override: true }
      .scope({ active: (q) => q.where({ deletedAt: null }) });
    void host().scope({ active: Model.scope((q) => q.where({ deletedAt: null }), { override: true }) }).base();
    const sluggable = () => Model.define("Page", "pages", { id: Column.Int32, title: Column.String, ...Sluggable.columns }).with(Sluggable);
    void sluggable()
      // @ts-expect-error `slug` is generated by Sluggable
      .generate({ slug: () => "x" });
    void sluggable().generate({ slug: Model.generate(() => "x", { override: true }) }).base();
  });

  test("a generator on a required column is the column's: the spread carries it, and it collides with nothing", () => {
    class Coded extends Model.trait({ code: Column.String.pipe(Column.generate(() => "x")) }).base() {}
    class Host extends Model.define("Host", "hosts", { id: Column.Int32.pipe(Column.generated), ...Coded.columns })
      .with(Coded)
      .base() {}
    expectTypeOf<Model.Values<Host>["code"]>().toEqualTypeOf<string | undefined>();
    // the trait's own `.generate` still collides with a host generator on the column
    class Generating extends Model.trait({ code: Column.String }).generate({ code: () => "y" }).base() {}
    void Model.define("Again", "agains", { id: Column.Int32.pipe(Column.generated), ...Generating.columns })
      .with(Generating)
      // @ts-expect-error `code` is generated by Generating
      .generate({ code: () => "z" });
  });

  test("a column's generator is declared in one place: a .generate entry over a piped generator is refused, override included", () => {
    const piped = { code: Column.Nullable(Column.String.pipe(Column.generate(() => "x"))), title: Column.String };
    class Coded extends Model.trait(piped).base() {}
    const coupon = () => Model.define("Coupon", "coupons", { id: Column.Int32.pipe(Column.generated), ...Coded.columns }).with(Coded);
    void coupon()
      // @ts-expect-error `code` pipes its own generator
      .generate({ code: () => "z" });
    void coupon()
      // @ts-expect-error an override cannot replace a piped generator
      .generate({ code: Model.generate(() => "z", { override: true }) });
    void Model.trait(piped)
      // @ts-expect-error the trait's own step too
      .generate({ code: () => "z" });
    void Model.trait(piped)
      // @ts-expect-error with an override too
      .generate({ code: Model.generate(() => "z", { override: true }) });
    // the other columns still take an entry
    void coupon().generate({ title: (draft) => String(draft.code) }).base();
    void Model.trait(piped).generate({ title: (draft) => String(draft.code) }).base();
    // a trait's entry over a column the host pipes a generator on: refused at .with, with nothing to override
    class Generating extends Model.trait({ title: Column.String }).generate({ title: () => "y" }).base() {}
    const refused = Model.define("Hb", "hbs", {
      id: Column.Int32.pipe(Column.generated),
      title: Column.String.pipe(Column.generate(() => "a")),
    }).with(Generating);
    expectTypeOf(refused).not.toHaveProperty("base");
    expectTypeOf(refused).not.toHaveProperty("override");
  });
});

describe("statics and Model.Trait.With", () => {
  class Findable extends Model.trait({ slug: Column.String }).base() {
    // a static returning records needs the caller's class: the generic `this`
    static findBySlug<T extends Model.Trait.With<Findable>>(this: T, slug: string) {
      return this.where({ slug }).first();
    }
    // a static that writes stays at the trait's view
    static clearSlugs() {
      return this.where({ slug: "" }).updateAll({ slug: "none" });
    }
  }
  class Page extends Model.define("Page", "pages", { id: Column.Int32.pipe(Column.generated), title: Column.String, ...Findable.columns })
    .with(Findable)
    .base() {}

  test("a host class is assignable to With<T>; the generic static returns the host's record with the trait's members", async () => {
    const page = (await Page.findBySlug("x"))!;
    expectTypeOf(page.title).toExtend<string>();
    expectTypeOf(page.slug).toExtend<string>();
    const host: Model.Trait.With<Findable> = Page;
    void host;
    expectTypeOf(Page.clearSlugs()).not.toBeAny();
    // the view's entry points: arguments at the trait's view, results at the host
    class Doors extends Model.trait({ slug: Column.String }).base() {
      static bySlug<T extends Model.Trait.With<Doors>>(this: T, slug: string) {
        return this.where((r) => r.slug.eq(slug)).limit(3).all();
      }
      static one<T extends Model.Trait.With<Doors>>(this: T, slug: string) {
        return this.findBy({ slug });
      }
      static firstOf<T extends Model.Trait.With<Doors>>(this: T) {
        return this.relation().offset(1).first();
      }
      static byId<T extends Model.Trait.With<Doors>>(this: T, id: number) {
        return this.find(id);
      }
      // a refs callback other than the where builder is not on the view
      // (traits.md "Statics", as built): the host's own signature stays,
      // and its refs over the deferred instance have no keys
      static latest<T extends Model.Trait.With<Doors>>(this: T) {
        // @ts-expect-error `slug` is not known on refs over InstanceType<T>
        return this.order((r) => r.slug).first();
      }
    }
    class Door extends Model.define("Door", "doors", { id: Column.Int32.pipe(Column.generated), title: Column.String, ...Doors.columns })
      .with(Doors)
      .base() {}
    expectTypeOf((await Door.bySlug("x"))[0]!.title).toExtend<string>();
    expectTypeOf((await Door.one("x"))!.title).toExtend<string>();
    expectTypeOf((await Door.firstOf())!.title).toExtend<string>();
    expectTypeOf((await Door.byId(1))!.title).toExtend<string>();
    // a host whose table the registered adapter types (tests/helpers/registry.ts
    // registers KyselyAdapter<TestDatabase>, which has `users`): its `query`
    // is the table's native surface, which the hosts above, on tables the
    // schema lacks, never had
    class Emailed extends Model.trait({ email: Column.String }).base() {
      static byEmail<T extends Model.Trait.With<Emailed>>(this: T, email: string) {
        return this.findBy({ email });
      }
      // the view names no table, so its native surfaces are `unknown`
      static native<T extends Model.Trait.With<Emailed>>(this: T) {
        expectTypeOf(this.query).toBeUnknown();
        expectTypeOf(this.relation().query).toBeUnknown();
        // @ts-expect-error nothing can be read from an unknown surface
        return this.query.selectFrom;
      }
    }
    class Member extends Model.define("Member", "users", {
      id: Column.Int32.pipe(Column.generated),
      role: Column.String,
      ...Emailed.columns,
    })
      .with(Emailed)
      .base() {}
    const member: Model.Trait.With<Emailed> = Member;
    void member;
    expectTypeOf((await Member.byEmail("a@b.c"))!.role).toExtend<string>();
    // a generic write static is unwritable: the payload over a deferred instance is unassignable (spec, "Statics")
    class Writes extends Model.trait({ slug: Column.String }).base() {
      static reset<T extends Model.Trait.With<Writes>>(this: T) {
        // @ts-expect-error the payload over InstanceType<T> is not assignable
        return this.where({ slug: "" }).updateAll({ slug: "none" });
      }
    }
    void Writes;
  });
});

describe("composition", () => {
  class Publishable extends Model.trait({ publishedAt: Column.Nullable(Column.Instant) })
    .with(SoftDelete)
    .scope({ published: (q) => q.active().where((r) => r.publishedAt.isNotNull()) })
    .base() {
    override restore() {
      return super.restore();
    }
    isLive() {
      return !this.isDeleted() && this.publishedAt !== null;
    }
  }

  test("a composing trait carries the composed one's requirement, scopes, members and statics; applying both is once", async () => {
    // the composed requirement reaches the host (`...Publishable.columns` would carry it)
    void Model.define("Bare", "bares", { id: Column.Int32, publishedAt: Column.Nullable(Column.Instant) })
      .with(Publishable)
      // @ts-expect-error `deletedAt` is required through SoftDelete
      .base();
    class Article extends Model.define("Article", "articles", {
      id: Column.Int32.pipe(Column.generated),
      ...SoftDelete.columns,
      ...Publishable.columns,
    })
      .with(Publishable)
      .base() {}
    const article = (await Article.first())!;
    expectTypeOf(article.isLive()).toEqualTypeOf<boolean>();
    expectTypeOf(article.isDeleted()).toEqualTypeOf<boolean>();
    void Article.published().active();
    expectTypeOf(Article.restoreAll).toBeFunction();
    // both, in either order: each once, no self-collision
    void Model.define("Both", "boths", { id: Column.Int32, ...SoftDelete.columns, ...Publishable.columns })
      .with(SoftDelete)
      .with(Publishable)
      .base();
    void Model.define("Both", "boths", { id: Column.Int32, ...SoftDelete.columns, ...Publishable.columns })
      .with(Publishable)
      .with(SoftDelete)
      .base();
  });
});
