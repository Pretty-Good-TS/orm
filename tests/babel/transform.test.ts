import { transformAsync } from "@babel/core";
import { describe, expect, test } from "vitest";
import plugin from "../../src/babel.js";

const transform = async (code: string) =>
  (await transformAsync(code, { plugins: [plugin], configFile: false }))!.code!;

describe("association code-splitting transform", () => {
  test("rewrites a default-import association target and removes the import", async () => {
    const out = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import Booking from "./Booking.js";
      export default class Bookable extends Model.define("Bookable", "bookables", {}).base() {
        bookings = Association.hasMany(Booking, { inverse: (b) => b.bookable });
      }
    `);
    expect(out).toContain(
      'Association.hasMany(() => import("./Booking.js").then(m => m.default), {'
    );
    expect(out).toContain("inverse: b => b.bookable");
    expect(out).not.toContain('import Booking from "./Booking.js"');
  });

  test("rewrites a target inside the .associations class expression, like a body member", async () => {
    const out = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import Booking from "./Booking.js";
      export default class Bookable extends Model.define("Bookable", "bookables", {})
        .associations((Base) => class extends Base {
          bookings = Association.hasMany(Booking, { inverse: (b) => b.bookable });
        })
        .base() {}
    `);
    expect(out).toContain(
      'Association.hasMany(() => import("./Booking.js").then(m => m.default), {'
    );
    expect(out).toContain("inverse: b => b.bookable");
    expect(out).not.toContain('import Booking from "./Booking.js"');
  });

  test("rewrites a target inside a trait's .associations class expression", async () => {
    const out = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import Tagging from "./Tagging.js";
      export class Taggable extends Model.trait()
        .associations((Base) => class extends Base {
          taggings = Association.hasMany(Tagging, { inverse: (t) => t.taggable });
        })
        .base() {}
    `);
    expect(out).toContain('Association.hasMany(() => import("./Tagging.js").then(m => m.default), {');
    expect(out).toContain("inverse: t => t.taggable");
    expect(out).not.toContain('import Tagging from "./Tagging.js"');
  });

  test("rewrites named imports through m.<name>", async () => {
    const out = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import { Booking } from "./models.js";
      class Bookable extends Model.define("Bookable", "bookables", {}).base() {
        bookings = Association.hasMany(Booking, { inverse: (b) => b.bookable });
      }
    `);
    expect(out).toContain('import("./models.js").then(m => m.Booking)');
    expect(out).not.toContain("import { Booking }");
  });

  test("covers hasOne and belongsTo, preserving the options argument", async () => {
    const out = await transform(`
      import { Model, Association, Column } from "@pretty-good/orm";
      import User from "./User.js";
      class Profile extends Model.define("Profile", "profiles", { userId: Column.Int32 }).base() {
        user = Association.belongsTo(User, { foreignKey: () => this.userId });
      }
    `);
    expect(out).toContain(
      'Association.belongsTo(() => import("./User.js").then(m => m.default), {'
    );
    expect(out).toContain("foreignKey: () => this.userId");
    expect(out).not.toContain('import User from "./User.js"');
  });

  test("keeps the import when other references remain (spec sites consume data)", async () => {
    const out = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import Booking from "./Booking.js";
      class CustomerProfile extends Model.define("CustomerProfile", "cps", {}).base() {
        bookings = Association.hasMany(Booking, { inverse: (b) => b.customerProfile });
      }
      export const spec = { bookings: Booking.scopes.upcoming };
    `);
    expect(out).toContain('import("./Booking.js").then(m => m.default)');
    expect(out).toContain('import Booking from "./Booking.js"');
    expect(out).toContain("Booking.scopes.upcoming");
  });

  test("only strips the rewritten specifier from multi-specifier imports", async () => {
    const out = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import { Booking, helper } from "./models.js";
      class Bookable extends Model.define("Bookable", "bookables", {}).base() {
        bookings = Association.hasMany(Booking, { inverse: (b) => b.bookable });
      }
      helper();
    `);
    expect(out).toContain('import { helper } from "./models.js"');
    expect(out).toContain('import("./models.js").then(m => m.Booking)');
  });

  test("only rewrites calls whose receiver is the ORM's own import", async () => {
    const out = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import EventEmitter from "events";
      import { collection } from "other-lib";
      collection.hasMany(() => EventEmitter);
    `);
    // an unrelated library's same-named method is untouched
    expect(out).toContain("collection.hasMany(() => EventEmitter)");
    expect(out).toContain('import EventEmitter from "events"');
    // a Model imported from somewhere else is not ours either
    const foreign = await transform(`
      import { Model, Association } from "some-other-orm";
      import Booking from "./Booking.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Association.hasMany(Booking, { inverse: (b) => b.x });
      }
    `);
    expect(foreign).toContain("Association.hasMany(Booking, {");
    expect(foreign).toContain('import Booking from "./Booking.js"');
  });

  test("accepts additional ORM module sources via options.modules", async () => {
    const out = (await transformAsync(
      `
      import Model from "../../src/Model.js";
      import Association from "../../src/model/Association.js";
      import Booking from "./Booking.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Association.hasMany(Booking, { inverse: (b) => b.x });
      }
    `,
      {
        plugins: [[plugin, { modules: ["../../src/model/Association.js"] }]],
        configFile: false,
      }
    ))!.code!;
    expect(out).toContain('import("./Booking.js").then(m => m.default)');
  });

  test("rewrites namespace-import targets", async () => {
    const out = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import * as Models from "./models.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Association.hasMany(Models.Booking, { inverse: (b) => b.x });
      }
    `);
    expect(out).toContain('import("./models.js").then(m => m.Booking)');
    expect(out).not.toContain("import * as Models");
  });

  test("handles string-named imports via computed access instead of crashing", async () => {
    const out = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import { "weird name" as B } from "./models.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Association.hasMany(B, { inverse: (b) => b.x });
      }
    `);
    expect(out).toContain('import("./models.js").then(m => m["weird name"])');
    expect(out).not.toContain("as B");
  });

  test("leaves non-association thunks, local classes, and other calls alone", async () => {
    const source = `
      import { Model, Association } from "@pretty-good/orm";
      const lazy = () => Something;
      class Something {}
      class Widget extends Model.define("Widget", "widgets", {}).base() {
        parts = Association.hasMany(Part, { inverse: (p) => p.widget });
      }
      class Part {}
      const other = someLib.hasMany(() => 42);
      const withParam = Association.hasMany((x) => x);
    `;
    const out = await transform(source);
    // local class targets (no import) are untouched
    expect(out).toContain("Association.hasMany(Part, {");
    expect(out).toContain("const lazy = () => Something");
    expect(out).toContain("someLib.hasMany(() => 42)");
    expect(out).toContain("Association.hasMany(x => x)");
  });

  test("rewrites every target of a polymorphic array independently", async () => {
    const out = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import Post from "./Post.js";
      import { Photo } from "./models.js";
      class Comment extends Model.define("Comment", "comments", {}).base() {
        commentable = Association.belongsTo.polymorphic([Post, Photo], { type: () => this.kind, id: () => this.subjectId });
      }
    `);
    expect(out).toContain('import("./Post.js").then(m => m.default)');
    expect(out).toContain('import("./models.js").then(m => m.Photo)');
    expect(out).toContain("type: () => this.kind");
    expect(out).not.toContain('import Post from "./Post.js"');
    expect(out).not.toContain("import { Photo }");
    // mixed arrays: local classes in the array stay untouched
    const mixed = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import Post from "./Post.js";
      class Local {}
      class Comment extends Model.define("Comment", "comments", {}).base() {
        commentable = Association.belongsTo.polymorphic([Post, Local]);
      }
    `);
    expect(mixed).toContain('import("./Post.js").then(m => m.default)');
    expect(mixed).toContain("Local]");
  });

  test("rewrites Association.via hop models alongside the target", async () => {
    const out = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import Organization from "./Organization.js";
      import Membership from "./Membership.js";
      class User extends Model.define("User", "users", {}).base() {
        organizations = Association.hasMany(Organization, {
          through: Association.via(Membership, (m) => [m.user, m.organization]),
        });
      }
    `);
    expect(out).toContain(
      'Association.hasMany(() => import("./Organization.js").then(m => m.default), {'
    );
    expect(out).toContain(
      'Association.via(() => import("./Membership.js").then(m => m.default), m => [m.user, m.organization])'
    );
    expect(out).not.toContain('import Organization from "./Organization.js"');
    expect(out).not.toContain('import Membership from "./Membership.js"');
    // every hop of a multi-hop path is its own split point; local hop
    // models (no import) stay as-is
    const multi = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import Feature from "./Feature.js";
      import Membership from "./Membership.js";
      class User extends Model.define("User", "users", {}).base() {
        features = Association.hasMany(Feature, {
          through: [
            Association.via(Membership, (m) => [m.user, m.organization]),
            Association.via(OrganizationFeature, (of) => [of.organization, of.feature]),
          ],
        });
      }
      class OrganizationFeature {}
    `);
    expect(multi).toContain(
      'Association.via(() => import("./Membership.js").then(m => m.default)'
    );
    expect(multi).toContain(
      "Association.via(OrganizationFeature, of => [of.organization, of.feature])"
    );
    // a via on some other library's object is untouched
    const foreign = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import { router } from "other-lib";
      import Membership from "./Membership.js";
      router.via(Membership, "somewhere");
    `);
    expect(foreign).toContain('router.via(Membership, "somewhere")');
    expect(foreign).toContain('import Membership from "./Membership.js"');
  });

  test("rewrites the class thunk of Column.foreignKey and drops the import", async () => {
    const out = await transform(`
      import { Model, Column } from "@pretty-good/orm";
      import User from "./User.js";
      class Profile extends Model.define("Profile", "profiles", {
        id: Column.Int32,
        userId: Column.Int32.pipe(Column.foreignKey(() => User)),
        selfId: Column.Int32.pipe(Column.foreignKey(Model.self)),
      }).base() {}
    `);
    expect(out).toContain('Column.foreignKey(() => import("./User.js").then(m => m.default))');
    expect(out).toContain("Column.foreignKey(Model.self)");
    expect(out).not.toContain('import User from "./User.js"');
  });

  test("rewrites every class in a Column.foreignKey list thunk, leaving Model.self", async () => {
    const out = await transform(`
      import { Model, Column } from "@pretty-good/orm";
      import User from "./User.js";
      import { Team } from "./models.js";
      class Note extends Model.define("Note", "notes", {
        id: Column.Int32,
        subjectId: Column.Int32.pipe(Column.foreignKey(() => [User, Team])),
        parentId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => [Model.self, User]))),
      }).base() {}
    `);
    expect(out).toContain(
      'Column.foreignKey(() => [import("./User.js").then(m => m.default), import("./models.js").then(m => m.Team)])',
    );
    expect(out).toContain('Column.foreignKey(() => [Model.self, import("./User.js").then(m => m.default)])');
    expect(out).not.toContain('import User from "./User.js"');
    expect(out).not.toContain('import { Team } from "./models.js"');
  });

  test("rewrites every class in a PolymorphicRef.columns thunk, through the modifiers, leaving Model.self", async () => {
    const out = await transform(`
      import { Model, Column, Association } from "@pretty-good/orm";
      import User from "./User.js";
      import { Team } from "./models.js";
      class Note extends Model.define("Note", "notes", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [User, Team]),
        ...Column.PolymorphicRef.columns.nullable.id(Column.Int64.number)({ parentType: "type", parentId: "id" }, () => [Model.self, User]),
        kind: Column.PolymorphicRef.discriminator(() => [Team]),
      }).base() {
        subject = Association.belongsTo.polymorphic([User, Team]);
      }
    `);
    // the names object is printed over several lines; compare on one
    const flat = out.replace(/\s+/g, " ");
    expect(flat).toContain(
      'Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [import("./User.js").then(m => m.default), import("./models.js").then(m => m.Team)])',
    );
    expect(flat).toContain(
      'Column.PolymorphicRef.columns.nullable.id(Column.Int64.number)({ parentType: "type", parentId: "id" }, () => [Model.self, import("./User.js").then(m => m.default)])',
    );
    expect(out).toContain('Column.PolymorphicRef.discriminator(() => [import("./models.js").then(m => m.Team)])');
    expect(out).toContain(
      'Association.belongsTo.polymorphic([() => import("./User.js").then(m => m.default), () => import("./models.js").then(m => m.Team)])',
    );
    expect(out).not.toContain('import User from "./User.js"');
    expect(out).not.toContain("import { Team }");
  });

  test("rewrites the classes in a single-column preset's targets thunk, through the delimiter modifier", async () => {
    const out = await transform(`
      import { Model, Column } from "@pretty-good/orm";
      import User from "./User.js";
      import { Team } from "./models.js";
      class Note extends Model.define("Note", "notes", {
        id: Column.Int32,
        a: Column.PolymorphicRef.delimited(() => [User, Model.self]),
        b: Column.Nullable(Column.PolymorphicRef.delimited.delimiter("|")(() => [Team])),
        c: Column.PolymorphicRef.json(() => [User, Team]),
      }).base() {}
    `);
    expect(out).toContain(
      'a: Column.PolymorphicRef.delimited(() => [import("./User.js").then(m => m.default), Model.self])',
    );
    expect(out).toContain(
      'b: Column.Nullable(Column.PolymorphicRef.delimited.delimiter("|")(() => [import("./models.js").then(m => m.Team)]))',
    );
    expect(out).toContain(
      'c: Column.PolymorphicRef.json(() => [import("./User.js").then(m => m.default), import("./models.js").then(m => m.Team)])',
    );
    expect(out).not.toContain('import User from "./User.js"');
    expect(out).not.toContain("import { Team }");
  });

  test("the new sites fire only on the ORM's own Column import", async () => {
    const out = await transform(`
      import { Column } from "some-other-lib";
      import User from "./User.js";
      const c = Column.foreignKey(() => User);
      const d = Column.PolymorphicRef.columns({ xType: "type", xId: "id" }, () => [User]);
    `);
    expect(out).toContain("Column.foreignKey(() => User)");
    expect(out.replace(/\s+/g, " ")).toContain('columns({ xType: "type", xId: "id" }, () => [User])');
    expect(out).toContain('import User from "./User.js"');
  });

  test("leaves a block-bodied or parameterized Column.foreignKey thunk alone, unsplit", async () => {
    const out = await transform(`
      import { Model, Column } from "@pretty-good/orm";
      import User from "./User.js";
      class Profile extends Model.define("Profile", "profiles", {
        id: Column.Int32,
        userId: Column.Int32.pipe(Column.foreignKey(() => { return User; })),
      }).base() {}
    `);
    expect(out).toContain("Column.foreignKey(() => {");
    expect(out).toContain('import User from "./User.js"');
    expect(out).not.toContain('import("./User.js")');
  });

  test("matches the ORM through a namespace import for the association sites", async () => {
    const out = await transform(`
      import * as Orm from "@pretty-good/orm";
      import Booking from "./Booking.js";
      class X extends Orm.Model.define("X", "xs", {}).base() {
        bookings = Orm.Association.hasMany(Booking, { inverse: (b) => b.x });
      }
    `);
    expect(out).toContain('Orm.Association.hasMany(() => import("./Booking.js").then(m => m.default), {');
    expect(out).not.toContain('import Booking from "./Booking.js"');
  });

  test("leaves hand-written thunks alone — they are not a supported form", async () => {
    const out = await transform(`
      import { Model, Association } from "@pretty-good/orm";
      import Booking from "./Booking.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Association.hasMany(() => Booking);
      }
    `);
    expect(out).toContain("Association.hasMany(() => Booking)");
    expect(out).toContain('import Booking from "./Booking.js"');
  });

  // A hasOne whose target is a relation (has-one-relation-target.md): a call
  // chain rooted at an imported model becomes the `{ target, query }`
  // wrapper the runtime reads, the model's import and the chain apart.
  describe("a hasOne target written as a relation", () => {
    test("a call on a default import", async () => {
      const out = await transform(`
        import { Model, Association } from "@pretty-good/orm";
        import Branch from "./Branch.js";
        export default class Organization extends Model.define("Organization", "organizations", {})
          .associations((Base) => class extends Base {
            primaryBranch = Association.hasOne(Branch.order((b) => b.id), { inverse: (b) => b.organization });
          })
          .base() {}
      `);
      expect(out).toContain('target: () => import("./Branch.js").then(m => m.default)');
      expect(out).toContain("relation: _Branch => _Branch.order(b => b.id)");
      expect(out).toMatch(/Association\.hasOne\(\{\s*target: \(\) => import/);
      expect(out).toContain("inverse: b => b.organization");
      expect(out).not.toContain('import Branch from "./Branch.js"');
    });

    test("a chain of scope call and order, on a named import", async () => {
      const out = await transform(`
        import { Model, Association } from "@pretty-good/orm";
        import { Version } from "./models.js";
        class Template extends Model.define("Template", "templates", {}).base() {
          draftVersion = Association.hasOne(
            Version.drafts().order((v) => v.createdAt, "desc"),
            { inverse: (v) => v.template },
          );
        }
      `);
      expect(out).toContain('target: () => import("./models.js").then(m => m.Version)');
      expect(out).toContain('relation: _Version => _Version.drafts().order(v => v.createdAt, "desc")');
      expect(out).not.toContain('from "./models.js"');
    });

    test("a model off a namespace import, and a where callback in the chain", async () => {
      const out = await transform(`
        import { Model, Association } from "@pretty-good/orm";
        import * as Models from "./models.js";
        class Template extends Model.define("Template", "templates", {}).base() {
          longest = Association.hasOne(
            Models.Version.where((v) => v.body.like("long%")).order((v) => v.rank),
            { inverse: (v) => v.template },
          );
        }
      `);
      expect(out).toContain('target: () => import("./models.js").then(m => m.Version)');
      expect(out).toContain('relation: _Version => _Version.where(v => v.body.like("long%")).order(v => v.rank)');
      expect(out).not.toContain("import * as Models");
    });

    test("hasOne.required takes the same targets, bare and query", async () => {
      const out = await transform(`
        import { Model, Association } from "@pretty-good/orm";
        import Branch from "./Branch.js";
        import Seal from "./Seal.js";
        class Organization extends Model.define("Organization", "organizations", {}).base() {
          primaryBranch = Association.hasOne.required(Branch.order((b) => b.id), { inverse: (b) => b.organization });
          seal = Association.hasOne.required(Seal, { inverse: (s) => s.organization });
        }
      `);
      expect(out).toContain("relation: _Branch => _Branch.order(b => b.id)");
      expect(out).toContain('Association.hasOne.required(() => import("./Seal.js").then(m => m.default), {');
      expect(out).not.toContain('import Branch from "./Branch.js"');
      expect(out).not.toContain('import Seal from "./Seal.js"');
    });

    test("a hasMany target written as a relation is split the same way", async () => {
      const out = await transform(`
        import { Model, Association } from "@pretty-good/orm";
        import Post from "./Post.js";
        class Writer extends Model.define("Writer", "writers", {}).base() {
          byRank = Association.hasMany(Post.published().order((p) => p.rank, "desc"), { inverse: (p) => p.writer });
          posts = Association.hasMany(Post, { inverse: (p) => p.writer });
        }
      `);
      expect(out).toContain('target: () => import("./Post.js").then(m => m.default)');
      expect(out).toContain('relation: _Post => _Post.published().order(p => p.rank, "desc")');
      expect(out).toContain('Association.hasMany(() => import("./Post.js").then(m => m.default), {');
      expect(out).not.toContain('import Post from "./Post.js"');
    });

    test("only the chain's root moves: another imported binding used inside the chain keeps its import", async () => {
      const out = await transform(`
        import { Model, Association } from "@pretty-good/orm";
        import Version from "./Version.js";
        import { FLOOR } from "./limits.js";
        class Template extends Model.define("Template", "templates", {}).base() {
          ranked = Association.hasOne(Version.where((v) => v.rank.gte(FLOOR)).order((v) => v.rank), {
            inverse: (v) => v.template,
          });
          count = Version.count();
        }
      `);
      expect(out).toContain("relation: _Version => _Version.where(v => v.rank.gte(FLOOR)).order(v => v.rank)");
      expect(out).toContain('import { FLOOR } from "./limits.js"');
      // Version is still referenced outside the target, so its import stays
      expect(out).toContain('import Version from "./Version.js"');
    });

    test("a module binding named like the chain function's parameter is not captured", async () => {
      const out = await transform(`
        import { Model, Association } from "@pretty-good/orm";
        import Version from "./Version.js";
        const _Version = 3;
        class Template extends Model.define("Template", "templates", {}).base() {
          ranked = Association.hasOne(Version.where((v) => v.rank.gte(_Version)).order((v) => v.rank), {
            inverse: (v) => v.template,
          });
        }
      `);
      expect(out).toContain("relation: _Version2 => _Version2.where(v => v.rank.gte(_Version)).order(v => v.rank)");
    });

    test("an imported function called directly is not a query: left as written", async () => {
      const out = await transform(`
        import { Model, Association } from "@pretty-good/orm";
        import { audited } from "./mixins.js";
        import Profile from "./Profile.js";
        class User extends Model.define("User", "users", {}).base() {
          profile = Association.hasOne(audited(Profile), { inverse: (p) => p.user });
          other = Association.hasOne(audited(Profile).order((p) => p.id), { inverse: (p) => p.user });
        }
      `);
      expect(out).toContain("Association.hasOne(audited(Profile), {");
      expect(out).toContain("Association.hasOne(audited(Profile).order(p => p.id), {");
      expect(out).toContain('import { audited } from "./mixins.js"');
      expect(out).toContain('import Profile from "./Profile.js"');
      expect(out).not.toContain("relation:");
    });

    test("left alone: a chain rooted at a local class, a query on the other doors, another library's hasOne", async () => {
      const out = await transform(`
        import { Model, Association } from "@pretty-good/orm";
        import { Association as Other } from "some-other-orm";
        import Branch from "./Branch.js";
        class Local extends Model.define("Local", "locals", {}).base() {}
        class X extends Model.define("X", "xs", {}).base() {
          a = Association.hasOne(Local.order((l) => l.id), { inverse: (l) => l.x });
          b = Association.belongsTo(Branch.order((b) => b.id));
          c = Other.hasOne(Branch.order((b) => b.id));
        }
      `);
      expect(out).toContain("Association.hasOne(Local.order(l => l.id), {");
      expect(out).toContain("Association.belongsTo(Branch.order(b => b.id))");
      expect(out).toContain("Other.hasOne(Branch.order(b => b.id))");
      expect(out).toContain('import Branch from "./Branch.js"');
    });
  });
});
