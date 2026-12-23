import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import { Branch, Company, Sheet, Template, Version } from "../helpers/picks.js";

// A hasOne whose target is a relation, at the type level
// (docs/implemented/has-one-relation-target.md): the member types as any
// hasOne everywhere it is read, and its write doors are gone.

describe("the declaration", () => {
  test("the descriptor records the target class, the inverse, presence and that it is a query", () => {
    const primary = Association.hasOne(Branch.order((b) => b.id), { inverse: (b) => b.company });
    expectTypeOf(primary).toMatchTypeOf<Association.HasOne<typeof Branch, "company", false, true, any>>();
    expectTypeOf(primary.first).toEqualTypeOf<true>();
    const draft = Association.hasOne(Version.drafts().order((v) => v.createdAt, "desc"), {
      inverse: (v) => v.template,
    });
    expectTypeOf(draft).toMatchTypeOf<Association.HasOne<typeof Version, "template", false, true, any>>();
    expectTypeOf(draft.first).toEqualTypeOf<true>();
    // an ad hoc where, a parameterized scope, several order calls
    const adHoc = Association.hasOne(
      Branch.inCity("Oslo")
        .where((b) => b.opened.gte(2000))
        .order((b) => b.opened)
        .order((b) => b.city, "desc", { nulls: "last" }),
      { inverse: (b) => b.company },
    );
    expectTypeOf(adHoc).toMatchTypeOf<Association.HasOne<typeof Branch, "company", false, true, any>>();
    expectTypeOf(adHoc.first).toEqualTypeOf<true>();
    const required = Association.hasOne.required(Branch.order((b) => b.id), { inverse: (b) => b.company });
    expectTypeOf(required).toMatchTypeOf<Association.HasOne<typeof Branch, "company", true, true, any>>();
    expectTypeOf(required.first).toEqualTypeOf<true>();
    // a relation with no order is an ordinary hasOne: not a first row
    const unordered = Association.hasOne(Version.drafts(), { inverse: (v) => v.template });
    expectTypeOf(unordered).toMatchTypeOf<Association.HasOne<typeof Version, "template", false, false, any>>();
    expectTypeOf(unordered.first).toEqualTypeOf<false>();
    const filtered = Association.hasOne.required(Version.where((v) => v.rank.gte(1)), { inverse: (v) => v.template });
    expectTypeOf(filtered).toMatchTypeOf<Association.HasOne<typeof Version, "template", true, false, any>>();
    expectTypeOf(filtered.first).toEqualTypeOf<false>();
    // a model class is not a relation target
    const plain = Association.hasOne(Sheet, { inverse: (s) => s.template });
    expectTypeOf(plain).toMatchTypeOf<Association.HasOne<typeof Sheet, "template", false, false, any>>();
    expectTypeOf(plain.first).toEqualTypeOf<false>();
  });

  test("the target and the inverse are checked like a bare class's", () => {
    // @ts-expect-error the inverse must be a belongsTo on the target
    Association.hasOne(Version.order((v) => v.createdAt), { inverse: (v) => v.body });
    // @ts-expect-error no such member on the target
    Association.hasOne(Version.order((v) => v.createdAt), { inverse: (v) => v.nope });
    // @ts-expect-error unknown column in the order pick
    Association.hasOne(Version.order((v) => v.nope), { inverse: (v) => v.template });
    // @ts-expect-error unknown scope
    Association.hasOne(Version.published(), { inverse: (v) => v.template });
    // @ts-expect-error unknown criteria key
    Association.hasOne(Version.where({ nope: 1 }), { inverse: (v) => v.template });
    // @ts-expect-error an inverse is required
    Association.hasOne(Version.drafts());
  });

  test("includes and annotate in the target are compile errors", () => {
    // @ts-expect-error includes belong in the include tree that loads the member
    Association.hasOne(Version.includes({ template: {} }).order((v) => v.createdAt), {
      inverse: (v) => v.template,
    });
    // @ts-expect-error annotate too
    Association.hasOne(Version.drafts().annotate((v) => ({ text: v.body })), {
      inverse: (v) => v.template,
    });
    // @ts-expect-error and on the required form
    Association.hasOne.required(Version.includes({ remarks: {} }), { inverse: (v) => v.template });
  });

  test("a relation is a has-side target only, and not with through", () => {
    // a hasMany takes one too (ordered-has-many.md)
    void Association.hasMany(Branch.order((b) => b.id), { inverse: (b) => b.company });
    // @ts-expect-error belongsTo takes the class
    Association.belongsTo(Company.order((c) => c.id));
    Association.hasOne(Branch.order((b) => b.id), {
      // @ts-expect-error a query target takes an inverse, not a through path
      through: Association.via(Branch, (b) => [b.company, b.company]),
    });
  });
});

describe("reading the member", () => {
  test("loaded: the record or undefined; required: the record", async () => {
    const company = (await Company.includes({ primaryBranch: {} }).first())!;
    expectTypeOf(company.primaryBranch?.city).toEqualTypeOf<Column.Branded<string, "text"> | undefined>();
    // @ts-expect-error optional: may be undefined
    void company.primaryBranch.city;
    const template = (await Template.includes({ draftVersion: { template: {}, remarks: {} } }).first())!;
    expectTypeOf(template.draftVersion!.template.name).toEqualTypeOf<Column.Branded<string, "text">>();
    expectTypeOf(template.draftVersion!.remarks.map((r) => r.text)).toEqualTypeOf<Column.Branded<string, "text">[]>();
    // @ts-expect-error not included: lazy
    void template.firstDraft.body;
  });

  test("unloaded: a lazy value of the record or undefined", async () => {
    const template = (await Template.first())!;
    const draft = await template.draftVersion;
    expectTypeOf(draft?.body).toEqualTypeOf<Column.Branded<string, "text"> | undefined>();
    // @ts-expect-error not loaded: the column is not readable synchronously
    void template.draftVersion.body;
  });

  test("specs, Preload.fn, record.include and Model.include", async () => {
    const spec = Preload.spec(Template, { draftVersion: {} });
    const fn = Preload.fn(spec, (t) => t.draftVersion?.body ?? null);
    expectTypeOf(fn).returns.toEqualTypeOf<Column.Branded<string, "text"> | null>();
    const template = (await Template.first())!;
    const more = await template.include({ longest: {} });
    expectTypeOf(more.longest?.id).toEqualTypeOf<Version["id"] | undefined>();
    const many = await Template.include([template], { lowestRanked: {} });
    void many[0]!.lowestRanked?.rank;
    // @ts-expect-error not part of the include
    void many[0]!.longest.rank;
  });
});

describe("filtering and ordering through the member", () => {
  test("columns of the picked row, existence, deeper paths", () => {
    Template.where((t) => t.draftVersion.body.eq("x")).order((t) => t.draftVersion.createdAt);
    Template.where((t) => t.draftVersion.some());
    Template.where((t) => t.draftVersion.some((v) => v.rank.gte(1)));
    Template.where((t) => t.draftVersion.none(Version.scopes.ranked));
    Company.where((c) => c.primaryBranch.rooms.count().gte(2));
    Company.where((c) => c.primaryBranch.some((b) => b.companyId.eq(c.id)));
    Template.annotate((t) => ({ body: t.draftVersion.body }));
    // @ts-expect-error no such column on Version
    Template.where((t) => t.draftVersion.nope.eq("x"));
    // @ts-expect-error body is text
    Template.where((t) => t.draftVersion.body.eq(1));
    // @ts-expect-error a singular member has no aggregates
    Template.where((t) => t.draftVersion.count().gte(1));
  });
});

describe("scopes on the member, and the native anchor", () => {
  test("a scope call and a scoped include are typed as for any hasOne", async () => {
    const lazy = (await Template.first())!;
    const ranked = await lazy.lowestRanked.drafts();
    expectTypeOf(ranked?.id).toEqualTypeOf<Version["id"] | undefined>();
    const scoped = (await Template.includes({ lowestRanked: Model.scoped(Version.scopes.drafts, {}) }).first())!;
    void scoped.lowestRanked.drafts()?.body;
    // @ts-expect-error no such scope on Version
    void lazy.lowestRanked.published();
  });

  test("a first-row member has no .query; an ordinary hasOne and an unordered relation keep it", async () => {
    const template = (await Template.first())!;
    expectTypeOf(template.plain.query).not.toBeNever();
    expectTypeOf(template.savedVersion.query).not.toBeNever();
    // the anchor's WHERE would cover every row the first is taken from:
    // the member reads as `never`, so any use of it is an error
    expectTypeOf(template.draftVersion.query).toBeNever();
    // @ts-expect-error nothing can be read off it
    void template.draftVersion.query.select;
    const loaded = (await Template.includes({ draftVersion: {} }).first())!;
    expectTypeOf(loaded.draftVersion!.query).toBeNever();
    // nor on a scope call on the member, loaded or not
    expectTypeOf(template.draftVersion.ranked().query).toBeNever();
    expectTypeOf(loaded.draftVersion!.ranked()!.query).toBeNever();
    expectTypeOf(template.plain.query).not.toBeNever();
    // nor when the member was included under a scope
    const scoped = (await Template.includes({ lowestRanked: Model.scoped(Version.scopes.drafts, {}) }).first())!;
    expectTypeOf(scoped.lowestRanked.drafts()!.query).toBeNever();
    // presence survives: the loaded optional member is still possibly undefined
    // @ts-expect-error optional
    void loaded.draftVersion.body;
  });
});

describe("no writes on a first-row member", () => {
  test("the unloaded handle has no create; a plain hasOne keeps it", async () => {
    const template = (await Template.first())!;
    // @ts-expect-error a first-row member takes no create
    void template.draftVersion.create;
    expectTypeOf(template.plain.create).toBeFunction();
  });

  test("no create slot and no update slot; a plain hasOne keeps both", async () => {
    const at = Temporal.Now.instant();
    void Template.create({ name: "n", plain: { title: "t", kind: "page" } });
    // @ts-expect-error not a payload slot
    void Template.create({ name: "n", draftVersion: { body: "b", createdAt: at } });
    const template = (await Template.first())!;
    void template.update({ plain: { title: "t", kind: "page" } });
    // an unordered relation is an ordinary hasOne: both slots and create
    void Template.create({ name: "n", savedVersion: { body: "b", rank: null, savedAt: at, createdAt: at } });
    void template.update({ savedVersion: (await Version.first())! });
    expectTypeOf(template.savedVersion.create).toBeFunction();
    // @ts-expect-error not a payload slot
    void template.update({ draftVersion: { body: "b" } });
    // @ts-expect-error nor for a record
    void template.update({ draftVersion: (await Version.first())! });
  });

  test("a relation target's plain-value conditions make those columns optional in a write through the member", async () => {
    const template = (await Template.first())!;
    // `cover` is Sheet.where({ kind: "cover" }): kind is filled
    void template.cover.create({ title: "t" });
    void template.cover.create({ title: "t", kind: "cover" });
    void Template.create({ name: "n", cover: { title: "t" } });
    void template.update({ cover: { title: "t" } });
    // @ts-expect-error title is not pinned by a plain value: still required
    void template.cover.create({});
    // @ts-expect-error a model-class target pins nothing
    void template.plain.create({ title: "t" });
  });

  test("a record passed to the slot comes back with the relation's plain-value conditions as written", async () => {
    const template = (await Template.first())!;
    const sheet = (await Sheet.first())!;
    expectTypeOf(sheet.kind).toEqualTypeOf<Column.Branded<"page" | "cover", "text">>();
    const updated = await template.update({ cover: sheet });
    expectTypeOf(updated.cover.kind).toEqualTypeOf<Column.Branded<"cover", "text">>();
    // a model-class target writes the key only
    const plain = await template.update({ plain: sheet });
    expectTypeOf(plain.plain.kind).toEqualTypeOf<Column.Branded<"page" | "cover", "text">>();
  });

  test("a required first-row member is not a required slot", () => {
    class Shelf extends Model.define("TypeShelf", "type_shelves", { id: Column.Int32.pipe(Column.generated) })
      .associations(
        (Base) =>
          class extends Base {
            first = Association.hasOne.required(Version.order((v) => v.body), { inverse: (v) => v.template });
          },
      )
      .base() {}
    // nothing to pass for `first`: it takes no slot
    void Shelf.create({});
  });
});
