import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

// The cast for a hasOne whose target is a relation
// (docs/implemented/has-one-relation-target.md): a company with branches (the
// pick by id, and a pick by a column with ties), a branch with rooms (a
// path that continues from the picked row), and a template with versions
// (a scope in the target, a descending order, a nullable order column, an
// ad hoc where, and a target with no order).

export class Company extends Model.define("Company", "companies", {
  id: Column.Int32.pipe(Column.generated),
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        branches = Association.hasMany(Branch, { inverse: (b) => b.company });
        primaryBranch = Association.hasOne(Branch.order((b) => b.id), {
          inverse: (b) => b.company,
        });
        // `opened` ties within a company: `id` breaks the tie
        oldestBranch = Association.hasOne(Branch.order((b) => b.opened), {
          inverse: (b) => b.company,
        });
        newestBranch = Association.hasOne(Branch.order((b) => b.opened, "desc"), {
          inverse: (b) => b.company,
        });
      },
  )
  .base() {}

export class Branch extends Model.define("Branch", "branches", {
  id: Column.Int32.pipe(Column.generated),
  companyId: Column.Int32.pipe(Column.foreignKey(() => Company)),
  city: Column.String,
  opened: Column.Int32,
})
  .associations(
    (Base) =>
      class extends Base {
        company = Association.belongsTo(Company);
        rooms = Association.hasMany(Room, { inverse: (r) => r.branch });
      },
  )
  .scope({
    inCity: (q) => (city: string) => q.where({ city }),
    // an uncorrelated subquery, and a correlated exists, for the plugin
    // and gate tests over a scoped include's filter
    roomy: (q) => q.where((b: any) => b.rooms.some()),
    withRooms: (q) => q.where((b: any) => b.rooms.some((r: any) => r.branchId.eq(b.id))),
  })
  .base() {}

export class Room extends Model.define("Room", "rooms", {
  id: Column.Int32.pipe(Column.generated),
  branchId: Column.Int32.pipe(Column.foreignKey(() => Branch)),
  seats: Column.Int32,
})
  .associations(
    (Base) =>
      class extends Base {
        branch = Association.belongsTo(Branch);
      },
  )
  .base() {}

export class Template extends Model.define("Template", "templates", {
  id: Column.Int32.pipe(Column.generated),
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        versions = Association.hasMany(Version, { inverse: (v) => v.template });
        draftVersion = Association.hasOne(
          Version.drafts().order((v) => v.createdAt, "desc"),
          { inverse: (v) => v.template },
        );
        firstDraft = Association.hasOne(Version.drafts().order((v) => v.id), {
          inverse: (v) => v.template,
        });
        // a relation with NO order: an ordinary hasOne over the saved rows
        // (at most one per template in the seed), writes included
        savedVersion = Association.hasOne(Version.where((v) => v.savedAt.isNotNull()), {
          inverse: (v) => v.template,
        });
        // a nullable order column: NULL placement follows the dialect
        lowestRanked = Association.hasOne(Version.order((v) => v.rank), {
          inverse: (v) => v.template,
        });
        rankedNullsFirst = Association.hasOne(
          Version.order((v) => v.rank, "asc", { nulls: "first" }),
          { inverse: (v) => v.template },
        );
        // an ad hoc where, and two order calls
        longest = Association.hasOne(
          Version.where((v) => v.body.like("long%"))
            .order((v) => v.rank, "desc", { nulls: "last" })
            .order((v) => v.createdAt),
          { inverse: (v) => v.template },
        );
        plain = Association.hasOne(Sheet, { inverse: (s) => s.template });
        // plain-value conditions: a write through the member fills them
        cover = Association.hasOne(Sheet.where({ kind: "cover" }).where((s) => s.title.like("%")), {
          inverse: (s) => s.template,
        });
      },
  )
  .base() {}

export class Version extends Model.define("Version", "versions", {
  id: Column.Int32.pipe(Column.generated),
  templateId: Column.Int32.pipe(Column.foreignKey(() => Template)),
  body: Column.String,
  rank: Column.Nullable(Column.Int32),
  savedAt: Column.Nullable(Column.Instant),
  createdAt: Column.Instant,
})
  .associations(
    (Base) =>
      class extends Base {
        template = Association.belongsTo(Template);
        remarks = Association.hasMany(Remark, { inverse: (r) => r.version });
      },
  )
  .scope({
    drafts: (q) => q.where({ savedAt: null }),
    ranked: (q) => q.where((v) => v.rank.isNotNull()),
  })
  .base() {}

export class Remark extends Model.define("Remark", "remarks", {
  id: Column.Int32.pipe(Column.generated),
  versionId: Column.Int32.pipe(Column.foreignKey(() => Version)),
  text: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        version = Association.belongsTo(Version);
      },
  )
  .base() {}

/** A plain hasOne target beside the query targets (one sheet per template). */
export class Sheet extends Model.define("Sheet", "sheets", {
  id: Column.Int32.pipe(Column.generated),
  templateId: Column.Int32.pipe(Column.foreignKey(() => Template)),
  title: Column.String,
  kind: Column.Literal("page", "cover"),
})
  .associations(
    (Base) =>
      class extends Base {
        template = Association.belongsTo(Template);
      },
  )
  .base() {}

export const pickModels = [Company, Branch, Room, Template, Version, Remark, Sheet];

/** Tables in the order foreign keys allow inserting them. */
export const pickTables = ["companies", "branches", "rooms", "templates", "versions", "remarks", "sheets"];

export const pickSeed = (): { [table: string]: { [column: string]: unknown }[] } => ({
  companies: [
    { id: 1, name: "Acme" },
    { id: 2, name: "Globex" },
    { id: 3, name: "Empty" }, // no branches
  ],
  branches: [
    // company 1: ids out of `opened` order, and a tie on `opened`
    { id: 12, company_id: 1, city: "Oslo", opened: 2001 },
    { id: 10, company_id: 1, city: "Bergen", opened: 2005 },
    { id: 11, company_id: 1, city: "Tromso", opened: 2001 },
    // company 2
    { id: 20, company_id: 2, city: "Lima", opened: 2010 },
    { id: 21, company_id: 2, city: "Cusco", opened: 1999 },
  ],
  rooms: [
    { id: 1, branch_id: 10, seats: 4 },
    { id: 2, branch_id: 10, seats: 8 },
    { id: 3, branch_id: 12, seats: 2 },
    { id: 4, branch_id: 20, seats: 6 },
    { id: 5, branch_id: 21, seats: 1 },
    { id: 6, branch_id: 21, seats: 1 },
    { id: 7, branch_id: 21, seats: 1 },
  ],
  templates: [
    { id: 1, name: "Welcome" },
    { id: 2, name: "Invoice" },
    { id: 3, name: "Bare" }, // no versions
    { id: 4, name: "Saved" }, // only saved versions: no draft
  ],
  versions: [
    // template 1: two drafts (4 is the newer), one saved
    { id: 1, template_id: 1, body: "long a", rank: 2, saved_at: "2026-01-05T00:00:00Z", created_at: "2026-01-01T00:00:00Z" },
    { id: 2, template_id: 1, body: "short", rank: null, saved_at: null, created_at: "2026-01-02T00:00:00Z" },
    { id: 4, template_id: 1, body: "long b", rank: 5, saved_at: null, created_at: "2026-01-03T00:00:00Z" },
    // template 2: two drafts created at the same instant (id breaks the tie)
    { id: 6, template_id: 2, body: "long c", rank: 1, saved_at: null, created_at: "2026-02-01T00:00:00Z" },
    { id: 5, template_id: 2, body: "long d", rank: 1, saved_at: null, created_at: "2026-02-01T00:00:00Z" },
    // template 4: saved only
    { id: 7, template_id: 4, body: "plain", rank: null, saved_at: "2026-03-02T00:00:00Z", created_at: "2026-03-01T00:00:00Z" },
  ],
  remarks: [
    { id: 1, version_id: 4, text: "good" },
    { id: 2, version_id: 4, text: "more" },
    { id: 3, version_id: 2, text: "old draft" },
    { id: 4, version_id: 5, text: "hm" },
  ],
  sheets: [{ id: 1, template_id: 1, title: "One", kind: "page" }],
});

// A trait that declares a query-target member over a POLYMORPHIC inverse:
// each host's newest memo. Folder 1 and Shelf 1 share an id, so only the
// type condition keeps their memos apart.
export class Memoed extends Model.trait()
  .associations(
    (Base) =>
      class extends Base {
        memos = Association.hasMany(Memo, { inverse: (m) => m.subject });
        latestMemo = Association.hasOne(Memo.order((m) => m.id, "desc"), { inverse: (m) => m.subject });
        latestStarred = Association.hasOne(Memo.starred().order((m) => m.id, "desc"), {
          inverse: (m) => m.subject,
        });
      },
  )
  .base() {}

export class Memo extends Model.define("Memo", "memos", {
  id: Column.Int32.pipe(Column.generated),
  ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Folder, Shelf]),
  text: Column.String,
  starred: Column.Boolean,
})
  .associations(
    (Base) =>
      class extends Base {
        subject = Association.belongsTo.polymorphic([Folder, Shelf]);
      },
  )
  .scope({ starred: (q) => q.where({ starred: true }) })
  .base() {}

export class Folder extends Model.define("Folder", "folders", {
  id: Column.Int32.pipe(Column.generated),
  name: Column.String,
})
  .with(Memoed)
  .base() {}

export class Shelf extends Model.define("Shelf", "shelves", {
  id: Column.Int32.pipe(Column.generated),
  name: Column.String,
})
  .with(Memoed)
  .base() {}

export const memoModels = [Memo, Folder, Shelf];
export const memoTables = ["folders", "shelves", "memos"];
export const memoSeed = (): { [table: string]: { [column: string]: unknown }[] } => ({
  folders: [
    { id: 1, name: "Inbox" },
    { id: 2, name: "Empty" },
  ],
  shelves: [{ id: 1, name: "Top" }],
  memos: [
    { id: 1, subject_type: "Folder", subject_id: 1, text: "first", starred: true },
    { id: 2, subject_type: "Shelf", subject_id: 1, text: "shelf memo", starred: false },
    { id: 3, subject_type: "Folder", subject_id: 1, text: "newest", starred: false },
    { id: 4, subject_type: "Shelf", subject_id: 1, text: "shelf newest", starred: true },
  ],
});
