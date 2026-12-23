import { describe, expectTypeOf, test } from "vitest";
import { Context, Effect, Schema } from "effect";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import type Payload from "../../src/model/Payload.js";
import type Orm from "../../src/Orm.js";
import { Charge, Membership, Note, Organization, PaymentMethod, Profile, User } from "../helpers/models.js";

// The write-side declarations (writes.md §3): every metadata combinator a
// payload type reads becomes a brand under the `orm/` prefix, so
// `Model.Values` and `Model.Changes` derive from the columns block alone.
// `TagOf`, `KindOf`, `Untagged` and the serialized shape read past the new
// brands exactly as they read past the kind brand.

class Article extends Model.define("Article", "articles", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  title: Column.String,
  slug: Column.String.pipe(Column.generate(() => "slug")),
  views: Column.Int32.pipe(Column.generate(() => Effect.succeed(0))),
  status: Column.Literal("draft", "published").pipe(Column.defaultTo("draft")),
  summary: Column.Nullable(Column.String),
  authorKey: Column.String.pipe(Column.immutable),
  version: Column.Int32.pipe(Column.lockVersion),
  createdAt: Column.createdAt,
  updatedAt: Column.updatedAt,
}).base() {}

type Values = Model.Values<Article>;
type Changes = Model.Changes<Article>;

describe("payload keys that name a member with no slot", () => {
  test("a plural or through member is refused on update and create, undefined included", async () => {
    const pm = (await PaymentMethod.first())!;
    // @ts-expect-error a has-many has no update slot, so the key is excess even as undefined
    void pm.update({ status: "ok", charges: undefined });
    // @ts-expect-error a through member has no create slot
    void User.create({ email: "a@b.c", role: "admin", organizations: undefined });
    void pm.update({ status: "ok", user: null as never });
  });
});

describe("Model.Values", () => {
  test("a column is required unless nullable, generated, app-generated, defaulted or the lock version", () => {
    const minimal: Values = { title: "t", authorKey: "a" };
    void minimal;
    // @ts-expect-error title is required
    const noTitle: Values = { authorKey: "a" };
    void noTitle;
    // @ts-expect-error authorKey is required: immutable does not make it optional
    const noAuthor: Values = { title: "t" };
    void noAuthor;
    const full: Values = {
      id: 1,
      title: "t",
      slug: "s",
      views: 3,
      status: "published",
      summary: null,
      authorKey: "a",
      version: 0,
      createdAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
      updatedAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
    };
    void full;
  });

  test("values are the untagged decoded types; unknown keys and wrong types are refused", () => {
    expectTypeOf<Values["title"]>().toEqualTypeOf<string>();
    expectTypeOf<Values["slug"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Values["views"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<Values["status"]>().toEqualTypeOf<"draft" | "published" | undefined>();
    expectTypeOf<Values["summary"]>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<Values["createdAt"]>().toEqualTypeOf<Temporal.Instant | undefined>();
    // @ts-expect-error not a column
    const unknown: Values = { title: "t", authorKey: "a", body: "b" };
    void unknown;
    // @ts-expect-error a number is not a string
    const wrong: Values = { title: 1, authorKey: "a" };
    void wrong;
    // @ts-expect-error not a member of the literal union
    const notLiteral: Values = { title: "t", authorKey: "a", status: "archived" };
    void notLiteral;
  });
});

describe("Model.Changes", () => {
  test("every column is optional; database-generated, immutable and lock-version columns are absent", () => {
    const empty: Changes = {};
    void empty;
    const some: Changes = { title: "t", slug: "s", status: "draft", summary: "x", updatedAt: Temporal.Now.instant() };
    void some;
    expectTypeOf<Changes["updatedAt"]>().toEqualTypeOf<Temporal.Instant | undefined>();
    // @ts-expect-error a database-generated column is never written
    const generated: Changes = { id: 2 };
    void generated;
    // @ts-expect-error an immutable column is absent from Changes
    const immutable: Changes = { authorKey: "b" };
    void immutable;
    // @ts-expect-error createdAt is immutable
    const created: Changes = { createdAt: Temporal.Now.instant() };
    void created;
    // @ts-expect-error the lock version is managed by the write
    const version: Changes = { version: 3 };
    void version;
    expectTypeOf<keyof Changes>().toEqualTypeOf<
      "title" | "slug" | "views" | "status" | "summary" | "updatedAt"
    >();
  });
});

describe("the brands read past", () => {
  test("TagOf, KindOf, Untagged and the serialized keys ignore the write-side brands", async () => {
    expectTypeOf<Column.TagOf<Article["id"]>>().toEqualTypeOf<"Article.id">();
    expectTypeOf<Column.TagOf<Article["slug"]>>().toEqualTypeOf<never>();
    expectTypeOf<Column.TagOf<Article["authorKey"]>>().toEqualTypeOf<never>();
    expectTypeOf<Column.KindOf<Article["id"]>>().toEqualTypeOf<"int32">();
    expectTypeOf<Column.KindOf<Article["slug"]>>().toEqualTypeOf<"text">();
    expectTypeOf<Column.KindOf<Article["createdAt"]>>().toEqualTypeOf<"instant">();
    expectTypeOf<Column.KindOf<Article["version"]>>().toEqualTypeOf<"int32">();
    expectTypeOf<Column.Untagged<Article["slug"]>>().toEqualTypeOf<string>();
    expectTypeOf<Column.Untagged<Article["status"]>>().toEqualTypeOf<"draft" | "published">();
    expectTypeOf<Column.Untagged<Article["createdAt"]>>().toEqualTypeOf<Temporal.Instant>();
    expectTypeOf<Column.Unkinded<Article["id"]>>().toEqualTypeOf<number & Brand.Brand<"Article.id">>();
    expectTypeOf<keyof Model.Serialized<Article>>().toEqualTypeOf<
      "id" | "title" | "slug" | "views" | "status" | "summary" | "authorKey" | "version" | "createdAt" | "updatedAt"
    >();
    expectTypeOf<Model.Serialized<Article>["slug"]>().toEqualTypeOf<string>();
    expectTypeOf<Model.Serialized<Article>["createdAt"]>().toEqualTypeOf<string>();
    const article = (await Article.first())!;
    const slug: string = article.slug;
    const status: "draft" | "published" = article.status;
    void slug;
    void status;
    // @ts-expect-error id is a number
    const bad: string = article.id;
    void bad;
    // the generated-at-app column still filters and narrows like any other
    void Article.where({ slug: "s", status: "draft" });
    void Article.where((a) => a.slug.eq("s"));
  });

  test("the readers answer per declaration", () => {
    expectTypeOf<Column.IsGenerated<Article["id"]>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsGenerated<Article["title"]>>().toEqualTypeOf<false>();
    expectTypeOf<Column.IsGenerate<Article["slug"]>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsGenerate<Article["createdAt"]>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsGenerate<Article["title"]>>().toEqualTypeOf<false>();
    expectTypeOf<Column.IsDefaulted<Article["status"]>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsImmutable<Article["authorKey"]>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsImmutable<Article["createdAt"]>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsImmutable<Article["updatedAt"]>>().toEqualTypeOf<false>();
    expectTypeOf<Column.IsLockVersion<Article["version"]>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsLockVersion<Article["id"]>>().toEqualTypeOf<false>();
    // the column form's onUpdate flag rides the phantom beside `row`
    expectTypeOf<Column.IsUpdateGenerated<Article["updatedAt"]>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsUpdateGenerated<Article["createdAt"]>>().toEqualTypeOf<false>();
    expectTypeOf<Column.IsUpdateGenerated<Article["slug"]>>().toEqualTypeOf<false>();
    expectTypeOf<Column.IsUpdateGenerated<Article["title"]>>().toEqualTypeOf<false>();
    class Stamped extends Model.define("Stamped", "stampeds", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      touched: Column.Nullable(Column.Int32.pipe(Column.generate(() => 1, { onUpdate: true }))),
    }).base() {}
    expectTypeOf<Column.IsUpdateGenerated<Stamped["touched"]>>().toEqualTypeOf<true>();
    // the generator's E and R ride the phantom: both free for the presets
    expectTypeOf<Column.GeneratorOf<Article["createdAt"]>>().toEqualTypeOf<{ readonly e: never; readonly r: never }>();
    expectTypeOf<Column.GeneratorOf<Article["title"]>>().toEqualTypeOf<never>();
  });

  test("a nullable column takes the brands inside Nullable", () => {
    class Draft extends Model.define("Draft", "drafts", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      note: Column.Nullable(Column.String).pipe(Column.immutable),
      stamp: Column.Nullable(Column.Instant).pipe(Column.generate(() => null)),
    }).base() {}
    expectTypeOf<Column.IsImmutable<Draft["note"]>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsGenerate<Draft["stamp"]>>().toEqualTypeOf<true>();
    expectTypeOf<Column.Untagged<Draft["note"]>>().toEqualTypeOf<string | null>();
    expectTypeOf<Column.Untagged<Draft["stamp"]>>().toEqualTypeOf<Temporal.Instant | null>();
    expectTypeOf<Model.Values<Draft>["stamp"]>().toEqualTypeOf<Temporal.Instant | null | undefined>();
    expectTypeOf<keyof Model.Changes<Draft>>().toEqualTypeOf<"stamp">();
  });
});

describe("Column.generate", () => {
  test("the generator's return is checked against the column", () => {
    void Column.String.pipe(Column.generate(() => "ok"));
    void Column.String.pipe(Column.generate(() => Effect.succeed("ok")));
    void Column.Int32.pipe(Column.generate(() => 1, { onUpdate: true }));
    // @ts-expect-error a number is not a string
    void Column.String.pipe(Column.generate(() => 1));
    // @ts-expect-error an Effect of the wrong type
    void Column.String.pipe(Column.generate(() => Effect.succeed(1)));
    // @ts-expect-error null on a non-nullable column
    void Column.String.pipe(Column.generate(() => null));
  });

  test("the check holds across column shapes: json, nullable, foreign keys, codecs, temporals, literals", () => {
    class A extends Model.define("A", "as", { id: Column.Int32 }).base() {}
    class B extends Model.define("B", "bs", { id: Column.Int32 }).base() {}
    class Rule {
      constructor(readonly text: string) {}
    }
    const Shape = Schema.Struct({ x: Schema.Number });
    const ruled = Column.String.pipe(
      Column.decodeTo(Schema.instanceOf(Rule), { decode: (text) => new Rule(text), encode: (rule) => rule.text }),
    );
    void Column.Json(Shape).pipe(Column.generate(() => ({ x: 1 })));
    void Column.Nullable(Column.Json(Shape)).pipe(Column.generate(() => null));
    void Column.Nullable(Column.String).pipe(Column.generate((): string | null => null));
    void Column.Int32.pipe(Column.foreignKey(() => [A, B]), Column.generate(() => 1));
    void ruled.pipe(Column.generate(() => new Rule("x")));
    void Column.Instant.pipe(Column.generate(() => Temporal.Now.instant()));
    void Column.Literal("a", "b").pipe(Column.generate(() => Effect.succeed("b" as const)));
    void Column.Int64.bigint.pipe(Column.generate(() => 1n));
    // @ts-expect-error the json shape is checked
    void Column.Json(Shape).pipe(Column.generate(() => ({ x: "1" })));
    // @ts-expect-error null on a non-nullable json column
    void Column.Json(Shape).pipe(Column.generate(() => null));
    // @ts-expect-error undefined is never a column's value
    void Column.String.pipe(Column.generate(() => undefined));
    // @ts-expect-error a string on a foreign key listing two models
    void Column.Int32.pipe(Column.foreignKey(() => [A, B]), Column.generate(() => "1"));
    // @ts-expect-error another class than the codec's
    void ruled.pipe(Column.generate(() => new Date()));
    // @ts-expect-error another temporal
    void Column.Instant.pipe(Column.generate(() => Temporal.Now.plainDateISO()));
    // @ts-expect-error a widened string on a literal column
    void Column.Literal("a", "b").pipe(Column.generate((): string => "a"));
    // @ts-expect-error a number on a bigint column
    void Column.Int64.bigint.pipe(Column.generate(() => 1));
  });

  test("a column whose type depends on a type parameter takes a generator, checked against that type", () => {
    // a prefixed id built per prefix (the consumer's public-id trait): the
    // column's type stays generic inside the builder
    const prefixed = <const Prefix extends string>(prefix: Prefix) => {
      const is = (value: unknown): value is `${Prefix}${string}` =>
        typeof value === "string" && value.startsWith(prefix);
      const column = Column.String.pipe(
        Column.decodeTo(Schema.declare(is), {
          decode: (text) => {
            if (is(text)) return text;
            throw new Error("unprefixed");
          },
          encode: (id) => id,
        }),
      );
      const generated = column.pipe(Column.generate((): `${Prefix}${string}` => `${prefix}abc`));
      const effectful = column.pipe(Column.generate(() => Effect.succeed<`${Prefix}${string}`>(`${prefix}abc`)));
      // @ts-expect-error a plain string is not the prefixed type
      void column.pipe(Column.generate((): string => "abc"));
      // @ts-expect-error a number is not the prefixed type
      void column.pipe(Column.generate(() => 1));
      return { generated, effectful };
    };
    // a literal-typed column whose literal is the parameter
    const fixed = <const T extends string>(value: T) =>
      Column.Literal(value).pipe(Column.generate(() => value));
    class Prefixed extends Model.define("Prefixed", "prefixed", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      code: prefixed("p_").generated,
      kind: fixed("one"),
    }).base() {}
    expectTypeOf<Column.Untagged<Prefixed["code"]>>().toEqualTypeOf<`p_${string}`>();
    expectTypeOf<Column.IsGenerate<Prefixed["code"]>>().toEqualTypeOf<true>();
    expectTypeOf<Model.Values<Prefixed>["code"]>().toEqualTypeOf<`p_${string}` | undefined>();
    expectTypeOf<Model.Values<Prefixed>["kind"]>().toEqualTypeOf<"one" | undefined>();
  });

  test("E and R are read off the brand", () => {
    class Boom extends Error {
      readonly _tag = "Boom";
    }
    class Clock extends Context.Service<Clock, { readonly now: () => number }>()("test/Clock") {}
    class Stamped extends Model.define("Stamped", "stamped", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      token: Column.String.pipe(
        Column.generate(() =>
          Effect.gen(function* () {
            const clock = yield* Clock;
            return String(clock.now());
          }),
        ),
      ),
      code: Column.String.pipe(Column.generate(() => Effect.fail(new Boom()) as Effect.Effect<string, Boom>)),
    }).base() {}
    expectTypeOf<Column.GeneratorOf<Stamped["token"]>["r"]>().toEqualTypeOf<Clock>();
    expectTypeOf<Column.GeneratorOf<Stamped["token"]>["e"]>().toEqualTypeOf<never>();
    expectTypeOf<Column.GeneratorOf<Stamped["code"]>["e"]>().toEqualTypeOf<Boom>();
  });
});

describe("records are readonly", () => {
  test("a column cannot be assigned on a record", async () => {
    const article = (await Article.first())!;
    // @ts-expect-error columns are readonly
    article.title = "x";
    // @ts-expect-error nullable columns too
    article.summary = null;
    const narrowed = (await Article.where({ status: "draft" }).first())!;
    // @ts-expect-error narrowed columns too
    narrowed.status = "draft";
  });
});

describe("the .generate chain step", () => {
  class Tagger extends Context.Service<Tagger, { readonly next: () => string }>()("test/Tagger") {}
  class Boom extends Error {
    readonly _tag = "Boom";
  }
  class Post extends Model.define("Post", "posts", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    title: Column.String,
    slug: Column.String,
    position: Column.Int32,
    parentId: Column.Nullable(Column.Int32),
    tag: Column.String,
    code: Column.String,
  })
    .scope({ roots: (q) => q.where({ parentId: null }) })
    .generate({
      slug: (draft) => {
        // the draft: required columns present, optional ones possibly
        // undefined (plain assignments: a generic assertion call inside a
        // contextually typed body is evaluated before the parameter type
        // settles and widens the block's inference)
        const title: string = draft.title;
        const id: number | undefined = draft.id;
        const parent: number | null | undefined = draft.parentId;
        // @ts-expect-error the id may be undefined on a create draft
        const present: number = draft.id;
        void id;
        void parent;
        void present;
        return title.toLowerCase();
      },
      // a query-backed generator: `q` is the relation with the earlier block's scopes
      position: Model.generate((draft, q) => q.roots().where({ parentId: draft.parentId ?? null }).count(), {
        onUpdate: true,
      }),
      tag: () =>
        Effect.gen(function* () {
          const tagger = yield* Tagger;
          return tagger.next();
        }),
      code: () => Effect.fail(new Boom()) as Effect.Effect<string, Boom>,
    })
    .scope({ late: (q) => q.where({ title: "late" }) })
    .base() {}

  test("block-generated columns are optional in Values and carry their E and R to the readers", () => {
    const minimal: Model.Values<Post> = { title: "t" };
    void minimal;
    expectTypeOf<Model.Values<Post>["slug"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Column.IsGenerate<Post["slug"]>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsGenerate<Post["title"]>>().toEqualTypeOf<false>();
    // the adapter service a query-backed generator needs is the write's own, excluded
    expectTypeOf<Payload.GeneratorRequirements<Post>>().toEqualTypeOf<Tagger>();
    expectTypeOf<Payload.GeneratorFailure<Post>>().toEqualTypeOf<Boom | Orm.Failure>();
    expectTypeOf<Payload.GeneratorRequirements<Article>>().toEqualTypeOf<never>();
    expectTypeOf<Payload.GeneratorFailure<Article>>().toEqualTypeOf<never>();
  });

  test("keys are excess-property checked, returns are checked against the column, q sees earlier blocks only", () => {
    void Model.define("P2", "p2", { id: Column.Int32.pipe(Column.generated), title: Column.String })
      // @ts-expect-error not a column
      .generate({ nope: () => "x" });
    void Model.define("P3", "p3", { id: Column.Int32.pipe(Column.generated), title: Column.String })
      // @ts-expect-error a number is not the column's type
      .generate({ title: () => 1 });
    void Model.define("P4", "p4", { id: Column.Int32.pipe(Column.generated), title: Column.String })
      // @ts-expect-error an Effect of the wrong type
      .generate({ title: () => Effect.succeed(1) });
    void Model.define("P5", "p5", { id: Column.Int32.pipe(Column.generated), title: Column.String })
      .generate({
        title: (_draft, q) =>
          // @ts-expect-error `late` is declared in a later block
          q.late().count().pipe(Effect.map(String)),
      })
      .scope({ late: (q) => q.where({ title: "x" }) });
    // options are the closed shape
    void Model.define("P6", "p6", { id: Column.Int32.pipe(Column.generated), title: Column.String }).generate({
      // @ts-expect-error not an option
      title: Model.generate(() => "x", { onCreate: true }),
    });
  });
});

// The single-row verbs (writes.md §1, §2): `create` on models and
// relations, `update` and `delete` on records, `insertAll`, and the
// generator-aware `updateAll`; payload literals narrow the result, a branch
// routed through a changed column is dropped, and each terminal carries
// the E and R the spec names.

type ErrorOf<T> = T extends Orm.EffectPromise<any, infer E, any> ? E : never;
type RequirementsOf<T> = T extends Orm.EffectPromise<any, any, infer R> ? R : never;

describe("create", () => {
  test("the model verb takes Values, narrows by the payload, and carries the write errors", async () => {
    const pending = User.create({ email: "a@x.com", role: "admin" });
    expectTypeOf<ErrorOf<typeof pending>>().toEqualTypeOf<
      Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed
    >();
    expectTypeOf<RequirementsOf<typeof pending>>().toEqualTypeOf<Orm.Adapter>();
    const user = await pending;
    expectTypeOf(user.role).toEqualTypeOf<Column.Branded<"admin", "text">>();
    expectTypeOf(user.email).toEqualTypeOf<Column.Branded<"a@x.com", "text">>();
    expectTypeOf(user.id).toEqualTypeOf<User["id"]>();
    // the record is a full record: handles, include, toJSON
    void user.paymentMethods.cards();
    void user.include({ profile: {} });
    // @ts-expect-error columns are readonly
    user.email = "b@x.com";
    // a widened payload value leaves the column wide
    const email: string = "x";
    const wide = await User.create({ email, role: "member" });
    expectTypeOf(wide.email).toEqualTypeOf<Column.Branded<string, "text">>();
    // @ts-expect-error role is required
    void User.create({ email: "a@x.com" });
    // @ts-expect-error not a column
    void User.create({ email: "a@x.com", role: "admin", nickname: "n" });
    const method = (await PaymentMethod.first())!;
    // @ts-expect-error a tagged value of another model is refused at the door
    void Profile.create({ userId: method.id, bio: null });
  });

  test("the array form returns records", async () => {
    const users = await User.create([
      { email: "a@x.com", role: "admin" },
      { email: "b@x.com", role: "member" },
    ]);
    expectTypeOf(users[0]!.role).toEqualTypeOf<Column.Branded<"admin" | "member", "text">>();
    expectTypeOf(users).toBeArray();
  });

  test("a relation's create makes narrowed columns optional and types them from N", async () => {
    const card = await PaymentMethod.ok().create({ userId: 1, kind: "card", chargesCount: 0 });
    expectTypeOf(card.status).toEqualTypeOf<Column.Branded<"ok", "text">>();
    const admin = await User.admins().create({ email: "c@x.com" });
    expectTypeOf(admin.role).toEqualTypeOf<Column.Branded<"admin", "text">>();
    // an explicit value must agree with the relation's narrowing
    void User.admins().create({ email: "c@x.com", role: "admin" });
    // @ts-expect-error the relation narrows role to "admin"
    void User.admins().create({ email: "c@x.com", role: "member" });
    // @ts-expect-error the key stays required where no narrowing supplies it
    void PaymentMethod.cards().create({ userId: 1, status: "ok", chargesCount: 0 });
    // a one-element in-list narrows to one value the equality can fill; a wider list cannot
    void PaymentMethod.where({ kind: ["card"] }).create({ userId: 1, status: "ok", chargesCount: 0 });
    // @ts-expect-error a union narrowing supplies no single value: the column stays required
    void PaymentMethod.where({ kind: ["card", "bank"] }).create({ userId: 1, status: "ok", chargesCount: 0 });
  });

  test("insertAll counts, takes onConflict skip only, and carries encoding failures", () => {
    const pending = User.insertAll([{ email: "a@x.com", role: "admin" }], { onConflict: "skip" });
    expectTypeOf(pending).toEqualTypeOf<
      Orm.EffectPromise<number, Orm.Failure | Orm.ValidationFailed, Orm.Adapter>
    >();
    void User.insertAll([{ email: "a@x.com", role: "admin" }]);
    // @ts-expect-error insert-or-update is upsertAll
    void User.insertAll([{ email: "a@x.com", role: "admin" }], { onConflict: "update" });
  });
});

describe("record.update and record.delete", () => {
  test("update takes Changes, returns a new record with the payload's narrowing folded in", async () => {
    const user = (await User.admins().first())!;
    const pending = user.update({ email: "z@x.com" });
    expectTypeOf<ErrorOf<typeof pending>>().toEqualTypeOf<
      Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | Orm.StaleRecord
    >();
    // a record captures its adapter: nothing to provide
    expectTypeOf<RequirementsOf<typeof pending>>().toEqualTypeOf<never>();
    const next = await pending;
    expectTypeOf(next.email).toEqualTypeOf<Column.Branded<"z@x.com", "text">>();
    // the receiver's narrowing is kept for columns the change did not name
    expectTypeOf(next.role).toEqualTypeOf<Column.Branded<"admin", "text">>();
    const demoted = await user.update({ role: "member" });
    expectTypeOf(demoted.role).toEqualTypeOf<Column.Branded<"member", "text">>();
    // @ts-expect-error a database-generated column is never written
    void user.update({ id: 2 });
    // @ts-expect-error not a member of the literal union
    void user.update({ role: "owner" });
    expectTypeOf(user.delete()).toEqualTypeOf<
      Orm.EffectPromise<void, Orm.Failure | Orm.StaleRecord, never>
    >();
  });

  test("a loaded branch routed through a changed column is dropped; the rest stay loaded", async () => {
    const charge = (await Charge.includes({ paymentMethod: {} }).first())!;
    const same = await charge.update({ amount: 5 });
    void same.paymentMethod.id;
    const moved = await charge.update({ paymentMethodId: 2 });
    // @ts-expect-error the branch is lazy again: its key changed
    void moved.paymentMethod.id;
    void (await moved.paymentMethod).id;
    const user = (await User.includes({ paymentMethods: {}, profile: {} }).first())!;
    const renamed = await user.update({ email: "r@x.com" });
    void renamed.paymentMethods[0]!.kind;
    void renamed.profile?.bio;
    const note = (await Note.includes({ subject: {} }).first())!;
    const retargeted = await note.update({ subjectType: "User" });
    // @ts-expect-error the polymorphic branch routes through the type column
    void retargeted.subject?.id;
    const edited = await note.update({ body: "b" });
    void edited.subject?.id;
  });
});

describe("updateAll and row-aware generators", () => {
  class Stamped extends Model.define("Stamped", "stamped", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    title: Column.String,
    touched: Column.String.pipe(Column.generate(() => "t", { onUpdate: true })),
    stamp: Column.String,
  })
    .generate({ stamp: Model.generate(() => "s", { onUpdate: true }) })
    .base() {}

  test("a bulk update is refused under a row-aware onUpdate generator unless the column is supplied", () => {
    // @ts-expect-error `stamp` is generated from the row, which a bulk update has none of
    void Stamped.updateAll({ title: "x" });
    // @ts-expect-error an undefined value does not supply it either
    void Stamped.updateAll({ title: "x", stamp: undefined });
    void Stamped.updateAll({ title: "x", stamp: "given" });
    // a column-level onUpdate generator needs no row: allowed
    void Stamped.where({ id: 1 }).updateAll({ title: "x", stamp: "given" });
    void Article.updateAll({ title: "x" });
  });
});

// Upserts and find-or-create (writes.md §2) under the postgres
// registration: the conflict target is optional and defaults to the
// primary key (so `id` is required when it is omitted), `update` picks
// supplied non-target columns, a nullable column is no target, and a
// `null` criterion is refused.

describe("upsert", () => {
  class Account extends Model.define("Account", "accounts", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    email: Column.String,
    name: Column.String,
    nickname: Column.Nullable(Column.String),
    code: Column.String.pipe(Column.immutable),
    createdAt: Column.createdAt,
    updatedAt: Column.updatedAt,
  }).base() {}

  test("the conflict target defaults to the primary key, which the payload must then carry", async () => {
    const pending = Account.upsert({ id: 1, email: "a@x.com", name: "A", code: "c" });
    expectTypeOf<ErrorOf<typeof pending>>().toEqualTypeOf<
      Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed
    >();
    const account = await pending;
    // the record narrows by the columns written on BOTH branches: the
    // conflict target (what the existing row matched on) and the update
    // set; a supplied column outside them keeps the existing row's value
    // on the conflict branch and reads as declared
    expectTypeOf(account.name).toEqualTypeOf<Column.Branded<"A", "text">>();
    expectTypeOf(account.code).toEqualTypeOf<Account["code"]>(); // immutable: never in the update set
    const byEmail = await Account.upsert(
      { email: "a@x.com", name: "A", nickname: "n", code: "c" },
      { conflict: (c) => [c.email], update: (c) => [c.name] },
    );
    expectTypeOf(byEmail.email).toEqualTypeOf<Column.Branded<"a@x.com", "text">>(); // the target
    expectTypeOf(byEmail.name).toEqualTypeOf<Column.Branded<"A", "text">>(); // picked
    expectTypeOf(byEmail.nickname).toEqualTypeOf<Account["nickname"]>(); // supplied, not picked
    const defaulted = await Account.upsert({ email: "a@x.com", name: "A", nickname: "n", code: "c" }, { conflict: (c) => [c.email] });
    expectTypeOf(defaulted.nickname).toEqualTypeOf<Column.Branded<"n", "text">>(); // the default set
    // a supplied onUpdate generator's column is written on both branches,
    // so it narrows like any column of the default set; a create-only
    // generator's column is not written on the conflict branch
    class Stamped extends Model.define("Stamped", "stampeds", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      email: Column.String,
      touched: Column.String.pipe(Column.generate(() => "x", { onUpdate: true })),
      slug: Column.String.pipe(Column.generate(() => "s")),
    }).base() {}
    const stamped = await Stamped.upsert({ email: "a@x.com", touched: "t", slug: "u" }, { conflict: (c) => [c.email] });
    expectTypeOf(stamped.touched).toEqualTypeOf<Stamped["touched"] & "t">();
    expectTypeOf(stamped.slug).toEqualTypeOf<Stamped["slug"]>();
    // @ts-expect-error without a conflict target the id is required
    void Account.upsert({ email: "a@x.com", name: "A", code: "c" });
    const maybe = undefined as number | undefined;
    // @ts-expect-error an id that may be undefined is not supplied
    void Account.upsert({ id: maybe, email: "a@x.com", name: "A", code: "c" });
    void Account.upsert({ email: "a@x.com", name: "A", code: "c" }, { conflict: (c) => [c.email] });
    void Account.upsert(
      { email: "a@x.com", name: "A", code: "c" },
      { conflict: (c) => [c.email], update: (c) => [c.name] },
    );
    expectTypeOf(
      Account.upsertAll([{ email: "a@x.com", name: "A", code: "c" }], { conflict: (c) => [c.email] }),
    ).toEqualTypeOf<Orm.EffectPromise<number, Orm.Failure | Orm.ValidationFailed, Orm.Adapter>>();
  });

  test("the update pick refuses a target column, a column the payload did not supply, and an empty pick; a nullable column is no target", () => {
    // the pick checks are type-level refusals: the terminal's E is the message
    type Refused<P> = ErrorOf<P> extends Orm.TypeError<infer M> ? M : never;
    const target = Account.upsert(
      { email: "a@x.com", name: "A", code: "c" },
      { conflict: (c) => [c.email], update: (c) => [c.email] },
    );
    expectTypeOf<Refused<typeof target>>().toEqualTypeOf<
      'the conflict target "email" is never written on the conflict branch'
    >();
    const unsupplied = Account.upsert(
      { email: "a@x.com", name: "A", code: "c" },
      { conflict: (c) => [c.email], update: (c) => [c.nickname] },
    );
    expectTypeOf<Refused<typeof unsupplied>>().toEqualTypeOf<
      '"nickname" is not supplied by the payload, so the conflict branch cannot write it'
    >();
    const empty = Account.upsert({ email: "a@x.com", name: "A", code: "c" }, { conflict: (c) => [c.email], update: () => [] });
    expectTypeOf<Refused<typeof empty>>().toEqualTypeOf<
      "an empty update pick writes nothing on the conflict branch; pick a column, or use insertAll with onConflict skip"
    >();
    const nullable = Account.upsert(
      { email: "a@x.com", name: "A", code: "c", nickname: "n" },
      { conflict: (c) => [c.nickname] },
    );
    expectTypeOf<Refused<typeof nullable>>().toEqualTypeOf<
      '"nickname" is nullable and cannot be a conflict target: a unique index treats NULLs as distinct'
    >();
    // a passing pick is the record
    const fine = Account.upsert({ email: "a@x.com", name: "A", code: "c" }, { conflict: (c) => [c.email], update: (c) => [c.name] });
    expectTypeOf<Refused<typeof fine>>().toEqualTypeOf<never>();
    // the update-only form targets the primary key: the id is required, and the pick is checked the same way
    void Account.upsert({ id: 1, email: "a@x.com", name: "A", code: "c" }, { update: (c) => [c.name] });
    // @ts-expect-error without a conflict option the id is required
    void Account.upsert({ email: "a@x.com", name: "A", code: "c" }, { update: (c) => [c.name] });
    // @ts-expect-error not a column
    void Account.upsert({ email: "a@x.com", name: "A", code: "c" }, { conflict: (c) => [c.handle] });
  });
});

describe("findOrCreateBy", () => {
  test("criteria are equalities without null, extras may be null, and the pair must cover the required columns", async () => {
    const found = await User.findOrCreateBy({ email: "a@x.com" }, { role: "admin" });
    expectTypeOf(found.email).toEqualTypeOf<Column.Branded<"a@x.com", "text">>();
    // the extra is written only on the create path, so it does not narrow
    expectTypeOf(found.role).toEqualTypeOf<Column.Branded<"admin" | "member", "text">>();
    const pending = User.findOrCreateBy({ email: "a@x.com" }, { role: "admin" });
    expectTypeOf<ErrorOf<typeof pending>>().toEqualTypeOf<Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed>();
    // a relation's narrowing supplies the rest
    void User.admins().findOrCreateBy({ email: "a@x.com" });
    void Profile.findOrCreateBy({ userId: 1 }, { bio: null });
    // @ts-expect-error role is required and neither side supplies it
    void User.findOrCreateBy({ email: "a@x.com" });
    // @ts-expect-error a null criterion can never conflict on a unique index
    void Profile.findOrCreateBy({ bio: null }, { userId: 1 });
    // @ts-expect-error not a column
    void User.findOrCreateBy({ handle: "h" }, { role: "admin" });
  });
});

// Nested writes and handle `create` (writes.md §3, §4): association slots
// in Values and Changes with one meaning per value, the exactly-one-of
// check for a required reference, the returned record loaded as far as
// the payload built, and `create` on hasMany handles and unloaded hasOne
// handles only.

describe("association slots on create", () => {
  test("a belongsTo slot takes a record or an inline insert, and exactly one of member and key", async () => {
    const pm = (await PaymentMethod.first())!;
    void Charge.create({ amount: 1, paymentMethod: pm });
    void Charge.create({ amount: 1, paymentMethod: { userId: 1, kind: "card", status: "ok", chargesCount: 0 } });
    void Charge.create({ amount: 1, paymentMethod: PaymentMethod.values({ userId: 1, kind: "card", status: "ok", chargesCount: 0 }) });
    void Charge.create({ amount: 1, paymentMethodId: 1 });
    // @ts-expect-error changes have nothing to reference on create
    void Charge.create({ amount: 1, paymentMethod: PaymentMethod.changes({ status: "ok" }) });
    // @ts-expect-error both the member and its key: two sources of truth
    void Charge.create({ amount: 1, paymentMethodId: 1, paymentMethod: pm });
    // @ts-expect-error neither the member nor its key: the reference is required
    void Charge.create({ amount: 1 });
    // @ts-expect-error a record of another model
    void Charge.create({ amount: 1, paymentMethod: (await User.first())! });
  });

  test("a polymorphic slot takes a record or Target.values, never a plain object; nullable keys accept null", async () => {
    const user = (await User.first())!;
    void Note.create({ body: "b" });
    void Note.create({ body: "b", subject: null });
    void Note.create({ body: "b", subject: user });
    void Note.create({ body: "b", subject: User.values({ email: "a@x.com", role: "admin" }) });
    void Note.create({ body: "b", subject: PaymentMethod.values({ userId: 1, kind: "card", status: "ok", chargesCount: 0 }) });
    // @ts-expect-error a plain object cannot name its target
    void Note.create({ body: "b", subject: { email: "a@x.com", role: "admin" } });
    // @ts-expect-error not a declared target
    void Note.create({ body: "b", subject: Charge.values({ amount: 1, paymentMethodId: 1 }) });
  });

  test("has-side slots: hasOne a record or insert, hasMany the full set, through never; the child's key is injected", async () => {
    const profile = (await Profile.first())!;
    const pm = (await PaymentMethod.first())!;
    void User.create({ email: "a@x.com", role: "admin", profile: { bio: null } });
    void User.create({ email: "a@x.com", role: "admin", profile });
    void User.create({
      email: "a@x.com",
      role: "admin",
      paymentMethods: [{ kind: "card", status: "ok", chargesCount: 0 }, pm],
      notes: [{ body: "as side: the pair is injected" }],
    });
    // @ts-expect-error a through slot has no join row to write
    void User.create({ email: "a@x.com", role: "admin", organizations: [] });
    // @ts-expect-error the child's own required columns still apply
    void User.create({ email: "a@x.com", role: "admin", paymentMethods: [{ kind: "card" }] });
  });

  test("the injected keys are the named inverse's key: a convention key, a picked key by its stamped name, a polymorphic pair", async () => {
    class Writer extends Model.define("Writer", "writers", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            authored = Association.hasMany(Doc, { inverse: (d) => d.author });
            reviewed = Association.hasMany(Doc, { inverse: (d) => d.reviewer });
            comments = Association.hasMany(Remark, { inverse: (r) => r.about });
          },
      )
      .base() {}
    class Doc extends Model.define("Doc", "docs", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      authorId: Column.Int32.pipe(Column.foreignKey(() => Writer)),
      // a second key to the same owner, picked under a non-convention name
      reviewedBy: Column.Int32.pipe(Column.foreignKey(() => Writer)),
      title: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            author = Association.belongsTo(Writer);
            reviewer = Association.belongsTo(Writer, { foreignKey: () => this.reviewedBy });
          },
      )
      .base() {}
    class Remark extends Model.define("Remark", "remarks", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      ...Column.PolymorphicRef.columns({ aboutType: "type", aboutId: "id" }, () => [Writer]),
      ...Column.PolymorphicRef.columns({ signerType: "type", signerId: "id" }, () => [Writer]),
      body: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            about = Association.belongsTo.polymorphic([Writer]);
            signer = Association.belongsTo.polymorphic([Writer]);
          },
      )
      .base() {}
    const writer = (await Writer.first())!;
    // the named member's key is injected; the other reference is the child's own
    void writer.authored.create({ title: "t", reviewedBy: 2 });
    void writer.authored.create({ title: "t", reviewer: writer });
    void writer.reviewed.create({ title: "t", authorId: 2 });
    void writer.reviewed.create({ title: "t", author: writer });
    // @ts-expect-error reviewedBy is not what `authored` injects
    void writer.authored.create({ title: "t" });
    // @ts-expect-error the child's own reference still needs exactly one of member and key
    void writer.reviewed.create({ title: "t" });
    // @ts-expect-error not both
    void writer.reviewed.create({ title: "t", authorId: 2, author: writer });
    // the named polymorphic member's columns are injected; a second polymorphic member's are not
    void writer.comments.create({ body: "b", signerType: "Writer", signerId: 1 });
    // @ts-expect-error signerType/signerId belong to `signer`, which `comments` does not route
    void writer.comments.create({ body: "b" });
    // the same injection rule on the slots of a create payload (the
    // exactly-one-of check inside a slot element is the runtime's)
    void Writer.create({ name: "w", authored: [{ title: "t", reviewedBy: 2 }], comments: [{ body: "b", signerType: "Writer", signerId: 1 }] });
    // @ts-expect-error the element's own columns stay required in an `authored` slot
    void Writer.create({ name: "w", authored: [{ reviewedBy: 2 }] });
  });

  test("the slot-less doors take the columns only: a required hasOne is not demanded, a required key is", async () => {
    class Site extends Model.define("Site", "sites", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            banner = Association.hasOne.required(Banner, { inverse: (b) => b.site });
          },
      )
      .base() {}
    class Banner extends Model.define("Banner", "banners", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      siteId: Column.Int32.pipe(Column.foreignKey(() => Site)),
      text: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            site = Association.belongsTo(Site);
          },
      )
      .base() {}
    void Site.insertAll([{ name: "n" }]);
    void Site.upsert({ id: 1, name: "n" });
    void Site.upsertAll([{ id: 1, name: "n" }]);
    void Site.findOrCreateBy({ name: "n" });
    // @ts-expect-error a slot is not a column
    void Site.insertAll([{ name: "n", banner: { text: "t" } }]);
    // without a member alternative the reference key is a plain required column
    void Charge.insertAll([{ amount: 1, paymentMethodId: 1 }]);
    void Charge.findOrCreateBy({ amount: 7 }, { paymentMethodId: 1 });
    // @ts-expect-error paymentMethodId is required: no slot can stand in for it here
    void Charge.insertAll([{ amount: 1 }]);
    // @ts-expect-error neither the criteria nor the extra supplies paymentMethodId
    void Charge.findOrCreateBy({ amount: 7 });
  });

  test("a belongsTo with a picked key: the picked column is the member's key for the exactly-one-of rule, by its stamped name", async () => {
    class Pay extends Model.define("Pay", "pays", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      kind: Column.String,
    }).base() {}
    class Bill extends Model.define("Bill", "bills", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      payRef: Column.Int32.pipe(Column.foreignKey(() => Pay)),
      // a second column tagged with Pay and no member of its own: a plain
      // required column, never confused with the picked key
      otherPayId: Column.Int32.pipe(Column.foreignKey(() => Pay)),
      amount: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            pay = Association.belongsTo(Pay, { foreignKey: () => this.payRef });
          },
      )
      .base() {}
    const pay = (await Pay.first())!;
    void Bill.create({ amount: 1, otherPayId: 2, pay });
    void Bill.create({ amount: 1, otherPayId: 2, payRef: 1 });
    // @ts-expect-error neither the member nor its picked key
    void Bill.create({ amount: 1, otherPayId: 2 });
    // @ts-expect-error both the member and its picked key
    void Bill.create({ amount: 1, otherPayId: 2, payRef: 1, pay });
    // @ts-expect-error the second tagged column is required on its own
    void Bill.create({ amount: 1, pay });
    // the stamp names the column at the type level and nothing else reads it
    expectTypeOf<Column.NameOf<Bill["payRef"]>>().toEqualTypeOf<"payRef">();
    expectTypeOf<Column.NameOf<Bill["amount"]>>().toEqualTypeOf<never>();
    expectTypeOf<Column.Untagged<Bill["payRef"]>>().toEqualTypeOf<number>();
    expectTypeOf<Column.TagOf<Bill["payRef"]>>().toEqualTypeOf<"Pay.id">();
    // a nullable picked key stamps too; both forms stay optional
    class Memo extends Model.define("Memo", "memos", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      payRef: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => Pay))),
      otherPayId: Column.Int32.pipe(Column.foreignKey(() => Pay)),
      text: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            pay = Association.belongsTo(Pay, { foreignKey: () => this.payRef });
          },
      )
      .base() {}
    void Memo.create({ text: "t", otherPayId: 2 });
    void Memo.create({ text: "t", otherPayId: 2, pay });
    void Memo.create({ text: "t", otherPayId: 2, payRef: null });
    expectTypeOf<Column.NameOf<Memo["payRef"]>>().toEqualTypeOf<"payRef">();
    expectTypeOf<Column.Untagged<Memo["payRef"]>>().toEqualTypeOf<number | null>();
    // only a tagged column is stamped, so a picked key must carry its
    // target's tag: an untagged pick is refused at the declaration, where
    // the cure is named, never left as a column the payload types cannot find
    class Loose extends Model.define("Loose", "looses", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      payNo: Column.Int32,
      text: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            // @ts-expect-error the picked column carries no identity tag
            pay = Association.belongsTo(Pay, { foreignKey: () => this.payNo });
          },
      )
      .base() {}
    expectTypeOf<Column.NameOf<Loose["payNo"]>>().toEqualTypeOf<never>();
    expectTypeOf<Column.NameOf<Loose["text"]>>().toEqualTypeOf<never>();
  });

  test("the id is stamped too: a belongsTo picking the id (a shared primary key) has a named key", async () => {
    class Pay extends Model.define("PayAccount", "pay_accounts", { id: Column.Int32.pipe(Column.primaryKey, Column.generated) }).base() {}
    class Wallet extends Model.define("Wallet", "wallets", {
      id: Column.Int32.pipe(Column.foreignKey(() => Pay)),
      label: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            pay = Association.belongsTo(Pay, { foreignKey: () => this.id });
          },
      )
      .base() {}
    expectTypeOf<Column.NameOf<Wallet["id"]>>().toEqualTypeOf<"id">();
    expectTypeOf<Column.NameOf<Pay["id"]>>().toEqualTypeOf<"id">();
    expectTypeOf<Payload.ReferenceKeyColumns<Wallet, "pay">>().toEqualTypeOf<"id">();
    const pay = (await Pay.first())!;
    void Wallet.create({ label: "l", id: 1 });
    void Wallet.create({ label: "l", pay });
    // @ts-expect-error neither the member nor its key, the id
    void Wallet.create({ label: "l" });
    // @ts-expect-error both
    void Wallet.create({ label: "l", pay, id: 1 });
    const wallet = (await Wallet.includes({ pay: {} }).first())!;
    // the member routes through the id: changing it drops the branch
    const moved = await wallet.update({ id: 2 });
    // @ts-expect-error lazy again
    void moved.pay.id;
  });

  test("a polymorphic member with picked columns: the picked columns are its keys by their stamped names", async () => {
    class A extends Model.define("A", "as", { id: Column.Int32.pipe(Column.primaryKey, Column.generated) }).base() {}
    class B extends Model.define("B", "bs", { id: Column.Int32.pipe(Column.primaryKey, Column.generated) }).base() {}
    class Thing extends Model.define("Thing", "things", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      kindCol: Column.PolymorphicRef.discriminator(() => [A, B]),
      refCol: Column.Int32.pipe(Column.foreignKey(() => [A, B])),
      refText: Column.PolymorphicRef.delimited(() => [A, B]),
      label: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            thing = Association.belongsTo.polymorphic([A, B], { type: () => this.kindCol, id: () => this.refCol });
            other = Association.belongsTo.polymorphic([A, B], { ref: () => this.refText });
          },
      )
      .base() {}
    const a = (await A.first())!;
    // the pair: the member, or both picked columns
    void Thing.create({ label: "l", thing: a, other: a });
    void Thing.create({ label: "l", kindCol: "A", refCol: 1, other: a });
    // @ts-expect-error neither, on a required member
    void Thing.create({ label: "l", other: a });
    // @ts-expect-error both
    void Thing.create({ label: "l", thing: a, kindCol: "A", refCol: 1, other: a });
    // the ref: a reference column is never a payload key, so the member is the one way
    // @ts-expect-error neither, on a required ref member
    void Thing.create({ label: "l", thing: a });
    // the picked columns route the member: a loaded branch is dropped when one changes
    const loaded = (await Thing.includes({ thing: {}, other: {} }).first())!;
    const retargeted = await loaded.update({ kindCol: "B" });
    // @ts-expect-error the branch is lazy again: its picked type column changed
    void retargeted.thing.id;
    void retargeted.other.id;
    const relabeled = await loaded.update({ label: "x" });
    void relabeled.thing.id;
    // the stamp names the picked columns at the type level
    expectTypeOf<Column.NameOf<Thing["kindCol"]>>().toEqualTypeOf<"kindCol">();
    expectTypeOf<Column.NameOf<Thing["refCol"]>>().toEqualTypeOf<"refCol">();
    expectTypeOf<Column.NameOf<Thing["refText"]>>().toEqualTypeOf<"refText">();
    expectTypeOf<Column.NameOf<Thing["label"]>>().toEqualTypeOf<never>();
  });

  test("a polymorphic member's convention columns are columns: a method named <member>Ref is not a key", async () => {
    class Peer extends Model.define("Peer", "peers", { id: Column.Int32.pipe(Column.primaryKey, Column.generated) }).base() {}
    class Post extends Model.define("Post", "posts", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Peer]),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Peer]);
          },
      )
      .base() {
      subjectRef() {
        return `${this.subjectType}:${this.subjectId}`;
      }
    }
    const peer = (await Peer.first())!;
    void Post.create({ subjectType: "Peer", subjectId: peer.id });
    void Post.create({ subject: peer });
    // @ts-expect-error neither
    void Post.create({});
  });

  test("a picked key routes its member; an unrelated column named <member>Id does not", async () => {
    class Pay extends Model.define("Pay", "pays", { id: Column.Int32.pipe(Column.primaryKey, Column.generated) }).base() {}
    class Bill extends Model.define("Bill", "bills", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      payRef: Column.Int32.pipe(Column.foreignKey(() => Pay)),
      payId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            pay = Association.belongsTo(Pay, { foreignKey: () => this.payRef });
          },
      )
      .base() {}
    const bill = (await Bill.includes({ pay: {} }).first())!;
    const same = await bill.update({ payId: 2 });
    void same.pay.id;
    const moved = await bill.update({ payRef: 2 });
    // @ts-expect-error the branch is lazy again: its picked key changed
    void moved.pay.id;
  });

  test("a required hasOne is a required member", async () => {
    class Owner extends Model.define("Owner", "owners", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            badge = Association.hasOne.required(Badge, { inverse: (b) => b.owner });
          },
      )
      .base() {}
    class Badge extends Model.define("Badge", "badges", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      ownerId: Column.Int32.pipe(Column.foreignKey(() => Owner)),
      code: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            owner = Association.belongsTo(Owner);
          },
      )
      .base() {}
    void Owner.create({ name: "n", badge: { code: "c" } });
    // @ts-expect-error the required member must be supplied
    void Owner.create({ name: "n" });
  });
});

describe("association slots on update", () => {
  test("singular members take a record, an insert or changes; null only on a nullable key; plural and through never", async () => {
    const charge = (await Charge.first())!;
    const pm = (await PaymentMethod.first())!;
    void charge.update({ paymentMethod: pm });
    void charge.update({ paymentMethod: { userId: 1, kind: "card", status: "ok", chargesCount: 0 } });
    void charge.update({ paymentMethod: PaymentMethod.changes({ status: "expired" }) });
    // @ts-expect-error the key is not nullable
    void charge.update({ paymentMethod: null });
    const note = (await Note.first())!;
    void note.update({ subject: null });
    void note.update({ subject: User.changes({ role: "member" }) });
    const user = (await User.first())!;
    void user.update({ profile: Profile.changes({ bio: "b" }) });
    void user.update({ profile: { bio: "b" } });
    // @ts-expect-error a plural slot is handle.create or handle.updateAll
    void user.update({ paymentMethods: [] });
    // @ts-expect-error through members are never slots
    void user.update({ organizations: [] });
  });
});

describe("both the member and its key are refused on every door", () => {
  test("an optional member too: create, values, changes, update and handle create", async () => {
    const user = (await User.first())!;
    const pm = (await PaymentMethod.first())!;
    const charge = (await Charge.first())!;
    // Note.subject is a nullable pair: optional, so the "neither" rule never fires
    void Note.create({ body: "b" });
    void Note.create({ body: "b", subject: user });
    void Note.create({ body: "b", subjectType: "User", subjectId: 1 });
    // @ts-expect-error the member and its id column
    void Note.create({ body: "b", subject: user, subjectId: 1 });
    // @ts-expect-error the member and its type column
    void Note.create({ body: "b", subject: user, subjectType: "User" });
    // @ts-expect-error the array form too
    void Note.create([{ body: "b", subject: user, subjectId: 1 }]);
    // @ts-expect-error Target.values
    void Note.values({ body: "b", subject: user, subjectId: 1 });
    // @ts-expect-error a relation's create
    void Note.short().create({ body: "b", subject: user, subjectId: 1 });
    // update never demands a reference, and refuses both
    void charge.update({ amount: 1 });
    void charge.update({ paymentMethodId: 2 });
    void charge.update({ paymentMethod: pm });
    // @ts-expect-error record.update
    void charge.update({ paymentMethod: pm, paymentMethodId: 2 });
    // @ts-expect-error Target.changes
    void Charge.changes({ paymentMethod: pm, paymentMethodId: 2 });
    // @ts-expect-error update with the polymorphic pair
    void (await Note.first())!.update({ subject: user, subjectType: "User" });
    // a handle create: the child's own optional reference
    class Helper extends Model.define("Helper", "helpers", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    }).base() {}
    class Owner extends Model.define("Owner", "owners", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    })
      .associations(
        (Base) =>
          class extends Base {
            things = Association.hasMany(Thing, { inverse: (t) => t.owner });
          },
      )
      .base() {}
    class Thing extends Model.define("Thing", "things", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      ownerId: Column.Int32.pipe(Column.foreignKey(() => Owner)),
      helperId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => Helper))),
      label: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            owner = Association.belongsTo(Owner);
            helper = Association.belongsTo(Helper);
          },
      )
      .base() {}
    const owner = (await Owner.first())!;
    const helper = (await Helper.first())!;
    void owner.things.create({ label: "l" });
    void owner.things.create({ label: "l", helper });
    void owner.things.create({ label: "l", helperId: 1 });
    // @ts-expect-error the child's own reference, both ways at once
    void owner.things.create({ label: "l", helper, helperId: 1 });
    // @ts-expect-error both on a slot ELEMENT: the rules fold over the elements (writes.md §15)
    void Owner.create({ things: [{ label: "l", helper, helperId: 1 }] });
    // @ts-expect-error the child's own door refuses both, required reference beside
    void Thing.create({ label: "l", ownerId: 1, helper, helperId: 1 });
  });
});

describe("the reference rules fold over the elements of a nested slot", () => {
  test("neither and both are refused on an inline element for its references other than the injected one", async () => {
    const pm = (await PaymentMethod.first())!;
    const org = (await Organization.first())!;
    // a has-side element: the injected key (userId through the inverse) is never demanded
    void User.create({ email: "a@x.com", role: "admin", paymentMethods: [{ kind: "card", status: "ok", chargesCount: 0 }] });
    // its OTHER reference must be supplied, as the member or the key
    void User.create({ email: "a@x.com", role: "admin", memberships: [{ role: "owner", organizationId: 1 }] });
    void User.create({ email: "a@x.com", role: "admin", memberships: [{ role: "owner", organization: org }] });
    // @ts-expect-error neither organization nor organizationId on the element
    void User.create({ email: "a@x.com", role: "admin", memberships: [{ role: "owner" }] });
    // @ts-expect-error both on the element
    void User.create({ email: "a@x.com", role: "admin", memberships: [{ role: "owner", organization: org, organizationId: 1 }] });
    // the array door too
    // @ts-expect-error neither, in the array form
    void User.create([{ email: "a@x.com", role: "admin", memberships: [{ role: "owner" }] }]);
    // a relation's create
    // @ts-expect-error neither, through a relation
    void User.admins().create({ email: "a@x.com", memberships: [{ role: "owner" }] });
    // a Target.values element behaves the same: alone it passes (its key may be injected
    // wherever it lands), as an element the fold demands the other reference
    void Membership.values({ role: "owner" });
    void User.create({ email: "a@x.com", role: "admin", memberships: [Membership.values({ role: "owner", organizationId: 1 })] });
    // @ts-expect-error neither, on a values element
    void User.create({ email: "a@x.com", role: "admin", memberships: [Membership.values({ role: "owner" })] });
    // a record element contributes nothing
    void User.create({ email: "a@x.com", role: "admin", paymentMethods: [pm] });
    // the polymorphic inverse: the owner is injected through the `as` member, nothing is demanded
    void User.create({ email: "a@x.com", role: "admin", notes: [{ body: "n" }] });
    // @ts-expect-error the member beside its key on a Note element
    void User.create({ email: "a@x.com", role: "admin", notes: [{ body: "n", subject: pm, subjectId: 1 }] });
  });

  test("a singular inline slot is checked as a payload of its target", async () => {
    // a has-side slot: the injected key is not demanded
    void User.create({ email: "a@x.com", role: "admin", profile: { bio: null } });
    // a belongsTo slot injects nothing: the inline PaymentMethod must name its user
    void Charge.create({ amount: 1, paymentMethod: { userId: 1, kind: "card", status: "ok", chargesCount: 0 } });
    // @ts-expect-error neither user nor userId on the inline PaymentMethod
    void Charge.create({ amount: 1, paymentMethod: { kind: "card", status: "ok", chargesCount: 0 } });
    // @ts-expect-error the same through Target.values
    void Charge.create({ amount: 1, paymentMethod: PaymentMethod.values({ kind: "card", status: "ok", chargesCount: 0 }) });
    // update's singular slots: an inline insert is checked, a record or changes contributes nothing
    const charge = (await Charge.first())!;
    void charge.update({ paymentMethod: { userId: 1, kind: "card", status: "ok", chargesCount: 0 } });
    void charge.update({ paymentMethod: PaymentMethod.changes({ status: "ok" }) });
    // @ts-expect-error neither on the inline insert under update
    void charge.update({ paymentMethod: { kind: "card", status: "ok", chargesCount: 0 } });
  });

  test("the fold recurses through the element's own slots", async () => {
    void User.create({
      email: "a@x.com",
      role: "admin",
      memberships: [{ role: "owner", organization: { name: "o", plan: "pro", memberships: [{ role: "member", userId: 2 }] } }],
    });
    // one line: the 6.0 and 7.0 compilers place this call's refusal on different lines of a multi-line literal
    // @ts-expect-error the innermost Membership names neither user nor userId (organization is injected there)
    void User.create({ email: "a@x.com", role: "admin", memberships: [{ role: "owner", organization: { name: "o", plan: "pro", memberships: [{ role: "member" }] } }] });
    // a handle's create folds over the child's own slots too
    const org = (await Organization.first())!;
    void org.memberships.create({ role: "owner", user: { email: "b@x.com", role: "member", memberships: [{ role: "member", organizationId: 1 }] } });
    // @ts-expect-error the nested Membership under the inline User names neither organization nor organizationId
    void org.memberships.create({ role: "owner", user: { email: "b@x.com", role: "member", memberships: [{ role: "member" }] } });
  });
});

describe("the returned record is loaded as far as the payload built", () => {
  test("record slots come back as themselves (belongsTo) or re-parented (has side); inserts as the tree they built", async () => {
    const pm = (await PaymentMethod.includes({ user: {} }).first())!;
    const charge = await Charge.create({ amount: 1, paymentMethod: pm });
    // by reference: the passed record's own type, its loaded tree included
    expectTypeOf(charge.paymentMethod).toEqualTypeOf<typeof pm>();
    void charge.paymentMethod.user.email;
    const inline = await Charge.create({ amount: 1, paymentMethod: { userId: 1, kind: "card", status: "ok", chargesCount: 0 } });
    expectTypeOf(inline.paymentMethod.kind).toEqualTypeOf<Column.Branded<"card" | "bank", "text">>();
    // @ts-expect-error the inserted branch is loaded bare: its own members are lazy
    void inline.paymentMethod.user.email;
    const deep = await User.create({
      email: "a@x.com",
      role: "admin",
      paymentMethods: [{ kind: "card", status: "ok", chargesCount: 0, charges: [{ amount: 1 }] }],
      profile: { bio: null },
    });
    void deep.paymentMethods[0]!.charges[0]!.amount;
    void deep.profile.bio;
    const profile = (await Profile.includes({ user: {} }).first())!;
    const reparented = await User.create({ email: "a@x.com", role: "admin", profile });
    // the key column reads as declared again, the inverse branch is gone from the type
    expectTypeOf(reparented.profile.userId).toEqualTypeOf<Profile["userId"]>();
    // the inverse branch was routed through the changed key, which names
    // the parent of this write: served from it as a bare exact record
    expectTypeOf(reparented.profile.user).toEqualTypeOf<Model.RecordType.Strict<User>>();
    expectTypeOf(deep.profile.user).toEqualTypeOf<Model.RecordType.Strict<User>>();
    expectTypeOf(deep.paymentMethods[0]!.user).toEqualTypeOf<Model.RecordType.Strict<User>>();
    const withNotes = await User.create({ email: "a@x.com", role: "admin", notes: [{ body: "n" }] });
    // the as side: the one owner class, not the polymorphic union, with the
    // `is` every polymorphic member has
    const { subject } = withNotes.notes[0]!;
    expectTypeOf(subject).toExtend<Model.RecordType.Strict<User>>();
    expectTypeOf(subject.role).toEqualTypeOf<Model.RecordType.Strict<User>["role"]>();
    void subject.is(User)?.email;
    void subject.is(PaymentMethod)?.kind;
    const viaHandle = await (await User.first())!.paymentMethods.create({ kind: "card", status: "ok", chargesCount: 0 });
    expectTypeOf(viaHandle.user).toEqualTypeOf<Model.RecordType.Strict<User>>();
    // the inverse named with a record is still served from the parent as
    // a bare exact record (writes.md section 15): the passed record's
    // loaded tree is not claimed, on a handle and in a nested slot alike
    const loadedUser = (await User.includes({ profile: {} }).first())!;
    const viaRecord = await loadedUser.paymentMethods.create({ kind: "card", status: "ok", chargesCount: 0, user: loadedUser });
    expectTypeOf(viaRecord.user).toEqualTypeOf<Model.RecordType.Strict<User>>();
    const nestedRecord = await User.create({
      email: "a@x.com",
      role: "admin",
      paymentMethods: [{ kind: "card", status: "ok", chargesCount: 0, user: loadedUser }],
    });
    expectTypeOf(nestedRecord.paymentMethods[0]!.user).toEqualTypeOf<Model.RecordType.Strict<User>>();
    const mixed = await User.create({
      email: "a@x.com",
      role: "admin",
      paymentMethods: [pm, { kind: "bank", status: "ok", chargesCount: 0 }],
    });
    // a mixed plural slot is the union of what each element became
    expectTypeOf(mixed.paymentMethods[0]!.id).toEqualTypeOf<PaymentMethod["id"]>();
    if (Array.isArray(mixed.paymentMethods[0]!.user)) void mixed.paymentMethods[0]!.user;
  });

  test("a nested model's hooks reach the parent's terminal", () => {
    class Boom extends Error {
      readonly _tag = "Boom";
    }
    class Child extends Model.define("Child", "children", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      parentId: Column.Int32.pipe(Column.foreignKey(() => Parent)),
      name: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            parent = Association.belongsTo(Parent);
          },
      )
      .hooks({ afterCreate: () => Effect.fail(new Boom()) })
      .base() {}
    class Parent extends Model.define("Parent", "parents", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            children = Association.hasMany(Child, { inverse: (c) => c.parent });
          },
      )
      .base() {}
    const pending = Parent.create({ name: "p", children: [{ name: "c" }] });
    expectTypeOf<ErrorOf<typeof pending>>().toEqualTypeOf<
      Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | Boom
    >();
    const plain = Parent.create({ name: "p" });
    expectTypeOf<ErrorOf<typeof plain>>().toEqualTypeOf<Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed>();
  });
});

describe("handle writes", () => {
  test("hasMany and through handles carry updateAll and deleteAll; hasMany handles insertAll with the key injected; singular handles none", async () => {
    const user = (await User.first())!;
    expectTypeOf(user.paymentMethods.updateAll({ status: "expired" })).toEqualTypeOf<
      Orm.EffectPromise<number, Orm.Failure | Orm.ValidationFailed, never>
    >();
    expectTypeOf(user.paymentMethods.cards().deleteAll()).toEqualTypeOf<Orm.EffectPromise<number, Orm.Failure, never>>();
    void user.paymentMethods.insertAll([{ kind: "card", status: "ok", chargesCount: 0 }], { onConflict: "skip" });
    void user.notes.insertAll([{ body: "b" }]);
    void user.organizations.updateAll({ plan: "pro" });
    void user.organizations.deleteAll();
    const loaded = (await User.includes({ paymentMethods: {} }).first())!;
    void loaded.paymentMethods.updateAll({ status: "ok" });
    // @ts-expect-error a through handle has no join row to insert
    void user.organizations.insertAll([{ name: "o", plan: "pro" }]);
    // @ts-expect-error the child's own required columns still apply
    void user.paymentMethods.insertAll([{ kind: "card" }]);
    const charge = (await Charge.first())!;
    // @ts-expect-error a singular handle has no bulk verbs
    void charge.paymentMethod.updateAll({ status: "ok" });
    // @ts-expect-error a singular handle has no bulk verbs
    void user.profile.deleteAll();
  });

  test("hasMany handles in every state and unloaded hasOne handles create; belongsTo, polymorphic, loaded hasOne and through do not", async () => {
    const user = (await User.first())!;
    const created = await user.paymentMethods.create({ kind: "card", status: "ok", chargesCount: 0 });
    expectTypeOf(created.kind).toEqualTypeOf<Column.Branded<"card", "text">>();
    // a chain's DECLARED narrowing makes its column optional (the runtime
    // fills every equality; only `narrows` reaches the type)
    void user.paymentMethods.ok().create({ kind: "card", chargesCount: 0 });
    void user.paymentMethods.cards().create({ kind: "card", status: "ok", chargesCount: 0 });
    // the as side: the pair is injected
    void user.notes.create({ body: "n" });
    const loaded = (await User.includes({ paymentMethods: {}, profile: {} }).first())!;
    void loaded.paymentMethods.create({ kind: "card", status: "ok", chargesCount: 0 });
    // the unloaded hasOne creates; a loaded, present one is the record
    void user.profile.create({ bio: null });
    // @ts-expect-error a loaded hasOne is the record itself (or undefined)
    void loaded.profile.create({ bio: null });
    const charge = (await Charge.first())!;
    // @ts-expect-error a belongsTo handle does not create: update the receiver instead
    void charge.paymentMethod.create({});
    const note = (await Note.first())!;
    // @ts-expect-error a polymorphic handle does not create
    void note.subject.create({});
    // @ts-expect-error a through handle needs a join row of its own
    void user.organizations.create({ name: "o", plan: "pro" });
  });
});
