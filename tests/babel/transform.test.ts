import { transformAsync } from "@babel/core";
import { describe, expect, test } from "vitest";
import plugin from "../../src/babel.js";

const transform = async (code: string) =>
  (await transformAsync(code, { plugins: [plugin], configFile: false }))!.code!;

describe("association code-splitting transform", () => {
  test("rewrites a default-import association target and removes the import", async () => {
    const out = await transform(`
      import { Model, Association } from "@repo/orm";
      import Booking from "./Booking.js";
      export default class Bookable extends Model.define("Bookable", "bookables", {}).base() {
        bookings = Association.hasMany(Booking);
      }
    `);
    expect(out).toContain(
      'Association.hasMany(() => import("./Booking.js").then(m => m.default))'
    );
    expect(out).not.toContain('import Booking from "./Booking.js"');
  });

  test("rewrites named imports through m.<name>", async () => {
    const out = await transform(`
      import { Model, Association } from "@repo/orm";
      import { Booking } from "./models.js";
      class Bookable extends Model.define("Bookable", "bookables", {}).base() {
        bookings = Association.hasMany(Booking);
      }
    `);
    expect(out).toContain('import("./models.js").then(m => m.Booking)');
    expect(out).not.toContain("import { Booking }");
  });

  test("covers hasOne and belongsTo, preserving the options argument", async () => {
    const out = await transform(`
      import { Model, Association } from "@repo/orm";
      import User from "./User.js";
      class Profile extends Model.define("Profile", "profiles", {}).base() {
        user = Association.belongsTo(User, { inverse: (u) => u.profile });
      }
    `);
    expect(out).toContain(
      'Association.belongsTo(() => import("./User.js").then(m => m.default), {'
    );
    expect(out).toContain("inverse: u => u.profile");
    expect(out).not.toContain('import User from "./User.js"');
  });

  test("keeps the import when other references remain (spec sites consume data)", async () => {
    const out = await transform(`
      import { Model, Association } from "@repo/orm";
      import Booking from "./Booking.js";
      class CustomerProfile extends Model.define("CustomerProfile", "cps", {}).base() {
        bookings = Association.hasMany(Booking);
      }
      export const spec = { bookings: Booking.scopes.upcoming };
    `);
    expect(out).toContain('import("./Booking.js").then(m => m.default)');
    expect(out).toContain('import Booking from "./Booking.js"');
    expect(out).toContain("Booking.scopes.upcoming");
  });

  test("only strips the rewritten specifier from multi-specifier imports", async () => {
    const out = await transform(`
      import { Model, Association } from "@repo/orm";
      import { Booking, helper } from "./models.js";
      class Bookable extends Model.define("Bookable", "bookables", {}).base() {
        bookings = Association.hasMany(Booking);
      }
      helper();
    `);
    expect(out).toContain('import { helper } from "./models.js"');
    expect(out).toContain('import("./models.js").then(m => m.Booking)');
  });

  test("only rewrites calls whose receiver is the ORM's own import", async () => {
    const out = await transform(`
      import { Model, Association } from "@repo/orm";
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
        bookings = Association.hasMany(Booking);
      }
    `);
    expect(foreign).toContain("Association.hasMany(Booking)");
    expect(foreign).toContain('import Booking from "./Booking.js"');
  });

  test("accepts additional ORM module sources via options.modules", async () => {
    const out = (await transformAsync(
      `
      import Model from "../../src/Model.js";
      import Association from "../../src/model/Association.js";
      import Booking from "./Booking.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Association.hasMany(Booking);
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
      import { Model, Association } from "@repo/orm";
      import * as Models from "./models.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Association.hasMany(Models.Booking);
      }
    `);
    expect(out).toContain('import("./models.js").then(m => m.Booking)');
    expect(out).not.toContain("import * as Models");
  });

  test("handles string-named imports via computed access instead of crashing", async () => {
    const out = await transform(`
      import { Model, Association } from "@repo/orm";
      import { "weird name" as B } from "./models.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Association.hasMany(B);
      }
    `);
    expect(out).toContain('import("./models.js").then(m => m["weird name"])');
    expect(out).not.toContain("as B");
  });

  test("leaves non-association thunks, local classes, and other calls alone", async () => {
    const source = `
      import { Model, Association } from "@repo/orm";
      const lazy = () => Something;
      class Something {}
      class Widget extends Model.define("Widget", "widgets", {}).base() {
        parts = Association.hasMany(Part);
      }
      class Part {}
      const other = someLib.hasMany(() => 42);
      const withParam = Association.hasMany((x) => x);
    `;
    const out = await transform(source);
    // local class targets (no import) are untouched
    expect(out).toContain("Association.hasMany(Part)");
    expect(out).toContain("const lazy = () => Something");
    expect(out).toContain("someLib.hasMany(() => 42)");
    expect(out).toContain("Association.hasMany(x => x)");
  });

  test("rewrites every target of a polymorphic array independently", async () => {
    const out = await transform(`
      import { Model, Association } from "@repo/orm";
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
      import { Model, Association } from "@repo/orm";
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
      import { Model, Association } from "@repo/orm";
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
      import { Model, Association } from "@repo/orm";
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
      import { Model, Association } from "@repo/orm";
      import { router } from "other-lib";
      import Membership from "./Membership.js";
      router.via(Membership, "somewhere");
    `);
    expect(foreign).toContain('router.via(Membership, "somewhere")');
    expect(foreign).toContain('import Membership from "./Membership.js"');
  });

  test("rewrites the class thunk of Column.tag and drops the import", async () => {
    const out = await transform(`
      import { Model, Column } from "@repo/orm";
      import User from "./User.js";
      class Profile extends Model.define("Profile", "profiles", {
        id: Column.Int32,
        userId: Column.Int32.pipe(Column.tag(() => User)),
        selfId: Column.Int32.pipe(Column.tag(Model.self)),
      }).base() {}
    `);
    expect(out).toContain('Column.tag(() => import("./User.js").then(m => m.default))');
    expect(out).toContain("Column.tag(Model.self)");
    expect(out).not.toContain('import User from "./User.js"');
  });

  test("rewrites every class in a PolymorphicRef.columns thunk, through the modifiers, leaving Model.self", async () => {
    const out = await transform(`
      import { Model, Column, Association } from "@repo/orm";
      import User from "./User.js";
      import { Team } from "./models.js";
      class Note extends Model.define("Note", "notes", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns("subject", () => [User, Team]),
        ...Column.PolymorphicRef.columns.nullable.id(Column.Int64.number)("parent", () => [Model.self, User]),
        kind: Column.PolymorphicRef.discriminator(() => [Team]),
      }).base() {
        subject = Association.belongsTo.polymorphic([User, Team]);
      }
    `);
    expect(out).toContain(
      'Column.PolymorphicRef.columns("subject", () => [import("./User.js").then(m => m.default), import("./models.js").then(m => m.Team)])',
    );
    expect(out).toContain(
      'Column.PolymorphicRef.columns.nullable.id(Column.Int64.number)("parent", () => [Model.self, import("./User.js").then(m => m.default)])',
    );
    expect(out).toContain('Column.PolymorphicRef.discriminator(() => [import("./models.js").then(m => m.Team)])');
    expect(out).toContain(
      'Association.belongsTo.polymorphic([() => import("./User.js").then(m => m.default), () => import("./models.js").then(m => m.Team)])',
    );
    expect(out).not.toContain('import User from "./User.js"');
    expect(out).not.toContain("import { Team }");
  });

  test("the new sites fire only on the ORM's own Column import", async () => {
    const out = await transform(`
      import { Column } from "some-other-lib";
      import User from "./User.js";
      const c = Column.tag(() => User);
      const d = Column.PolymorphicRef.columns("x", () => [User]);
    `);
    expect(out).toContain("Column.tag(() => User)");
    expect(out).toContain('columns("x", () => [User])');
    expect(out).toContain('import User from "./User.js"');
  });

  test("leaves a block-bodied or parameterized Column.tag thunk alone, unsplit", async () => {
    const out = await transform(`
      import { Model, Column } from "@repo/orm";
      import User from "./User.js";
      class Profile extends Model.define("Profile", "profiles", {
        id: Column.Int32,
        userId: Column.Int32.pipe(Column.tag(() => { return User; })),
      }).base() {}
    `);
    expect(out).toContain("Column.tag(() => {");
    expect(out).toContain('import User from "./User.js"');
    expect(out).not.toContain('import("./User.js")');
  });

  test("matches the ORM through a namespace import for the association sites", async () => {
    const out = await transform(`
      import * as Orm from "@repo/orm";
      import Booking from "./Booking.js";
      class X extends Orm.Model.define("X", "xs", {}).base() {
        bookings = Orm.Association.hasMany(Booking);
      }
    `);
    expect(out).toContain('Orm.Association.hasMany(() => import("./Booking.js").then(m => m.default))');
    expect(out).not.toContain('import Booking from "./Booking.js"');
  });

  test("leaves hand-written thunks alone — they are not a supported form", async () => {
    const out = await transform(`
      import { Model, Association } from "@repo/orm";
      import Booking from "./Booking.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Association.hasMany(() => Booking);
      }
    `);
    expect(out).toContain("Association.hasMany(() => Booking)");
    expect(out).toContain('import Booking from "./Booking.js"');
  });
});
