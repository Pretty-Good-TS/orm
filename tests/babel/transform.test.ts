import { transformAsync } from "@babel/core";
import { describe, expect, it } from "vitest";
import plugin from "../../src/babel.js";

const transform = async (code: string) =>
  (await transformAsync(code, { plugins: [plugin], configFile: false }))!.code!;

describe("association code-splitting transform", () => {
  it("rewrites a default-import association target and removes the import", async () => {
    const out = await transform(`
      import Model from "@repo/orm";
      import Booking from "./Booking.js";
      export default class Bookable extends Model.define("Bookable", "bookables", {}).base() {
        bookings = Model.hasMany(Booking);
      }
    `);
    expect(out).toContain(
      'Model.hasMany(() => import("./Booking.js").then(m => m.default))',
    );
    expect(out).not.toContain('import Booking from "./Booking.js"');
  });

  it("rewrites named imports through m.<name>", async () => {
    const out = await transform(`
      import Model from "@repo/orm";
      import { Booking } from "./models.js";
      class Bookable extends Model.define("Bookable", "bookables", {}).base() {
        bookings = Model.hasMany(Booking);
      }
    `);
    expect(out).toContain('import("./models.js").then(m => m.Booking)');
    expect(out).not.toContain('import { Booking }');
  });

  it("covers hasOne and belongsTo, preserving the options argument", async () => {
    const out = await transform(`
      import Model from "@repo/orm";
      import User from "./User.js";
      class Profile extends Model.define("Profile", "profiles", {}).base() {
        user = Model.belongsTo(User, { inverse: (u) => u.profile });
      }
    `);
    expect(out).toContain(
      'Model.belongsTo(() => import("./User.js").then(m => m.default), {',
    );
    expect(out).toContain("inverse: u => u.profile");
    expect(out).not.toContain('import User from "./User.js"');
  });

  it("keeps the import when other references remain (spec sites consume data)", async () => {
    const out = await transform(`
      import Model from "@repo/orm";
      import Booking from "./Booking.js";
      class CustomerProfile extends Model.define("CustomerProfile", "cps", {}).base() {
        bookings = Model.hasMany(Booking);
      }
      export const spec = { bookings: Booking.scopes.upcoming };
    `);
    expect(out).toContain('import("./Booking.js").then(m => m.default)');
    expect(out).toContain('import Booking from "./Booking.js"');
    expect(out).toContain("Booking.scopes.upcoming");
  });

  it("only strips the rewritten specifier from multi-specifier imports", async () => {
    const out = await transform(`
      import Model from "@repo/orm";
      import { Booking, helper } from "./models.js";
      class Bookable extends Model.define("Bookable", "bookables", {}).base() {
        bookings = Model.hasMany(Booking);
      }
      helper();
    `);
    expect(out).toContain('import { helper } from "./models.js"');
    expect(out).toContain('import("./models.js").then(m => m.Booking)');
  });

  it("only rewrites calls whose receiver is the ORM's own import", async () => {
    const out = await transform(`
      import Model from "@repo/orm";
      import EventEmitter from "events";
      import { collection } from "other-lib";
      collection.hasMany(() => EventEmitter);
    `);
    // an unrelated library's same-named method is untouched
    expect(out).toContain("collection.hasMany(() => EventEmitter)");
    expect(out).toContain('import EventEmitter from "events"');
    // a Model imported from somewhere else is not ours either
    const foreign = await transform(`
      import Model from "some-other-orm";
      import Booking from "./Booking.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Model.hasMany(Booking);
      }
    `);
    expect(foreign).toContain("Model.hasMany(Booking)");
    expect(foreign).toContain('import Booking from "./Booking.js"');
  });

  it("accepts additional ORM module sources via options.modules", async () => {
    const out = (await transformAsync(
      `
      import Model from "../../src/Model.js";
      import Booking from "./Booking.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Model.hasMany(Booking);
      }
    `,
      {
        plugins: [[plugin, { modules: ["../../src/Model.js"] }]],
        configFile: false,
      },
    ))!.code!;
    expect(out).toContain('import("./Booking.js").then(m => m.default)');
  });

  it("rewrites namespace-import targets", async () => {
    const out = await transform(`
      import Model from "@repo/orm";
      import * as Models from "./models.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Model.hasMany(Models.Booking);
      }
    `);
    expect(out).toContain('import("./models.js").then(m => m.Booking)');
    expect(out).not.toContain('import * as Models');
  });

  it("handles string-named imports via computed access instead of crashing", async () => {
    const out = await transform(`
      import Model from "@repo/orm";
      import { "weird name" as B } from "./models.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Model.hasMany(B);
      }
    `);
    expect(out).toContain('import("./models.js").then(m => m["weird name"])');
    expect(out).not.toContain("as B");
  });

  it("leaves non-association thunks, local classes, and other calls alone", async () => {
    const source = `
      import Model from "@repo/orm";
      const lazy = () => Something;
      class Something {}
      class Widget extends Model.define("Widget", "widgets", {}).base() {
        parts = Model.hasMany(Part);
      }
      class Part {}
      const other = someLib.hasMany(() => 42);
      const withParam = Model.hasMany((x) => x);
    `;
    const out = await transform(source);
    // local class targets (no import) are untouched
    expect(out).toContain("Model.hasMany(Part)");
    expect(out).toContain("const lazy = () => Something");
    expect(out).toContain("someLib.hasMany(() => 42)");
    expect(out).toContain("Model.hasMany(x => x)");
  });

  it("rewrites every target of a polymorphic array independently", async () => {
    const out = await transform(`
      import Model from "@repo/orm";
      import Post from "./Post.js";
      import { Photo } from "./models.js";
      class Comment extends Model.define("Comment", "comments", {}).base() {
        commentable = Model.belongsTo([Post, Photo], { layout: "columns", typeColumn: "kind" });
      }
    `);
    expect(out).toContain('import("./Post.js").then(m => m.default)');
    expect(out).toContain('import("./models.js").then(m => m.Photo)');
    expect(out).toContain('typeColumn: "kind"');
    expect(out).not.toContain('import Post from "./Post.js"');
    expect(out).not.toContain("import { Photo }");
    // mixed arrays: local classes in the array stay untouched
    const mixed = await transform(`
      import Model from "@repo/orm";
      import Post from "./Post.js";
      class Local {}
      class Comment extends Model.define("Comment", "comments", {}).base() {
        commentable = Model.belongsTo([Post, Local]);
      }
    `);
    expect(mixed).toContain('import("./Post.js").then(m => m.default)');
    expect(mixed).toContain("Local]");
  });

  it("rewrites a through join model alongside the target", async () => {
    const out = await transform(`
      import Model from "@repo/orm";
      import Organization from "./Organization.js";
      import Membership from "./Membership.js";
      class User extends Model.define("User", "users", {}).base() {
        organizations = Model.hasMany(Organization, { through: Membership, source: (m) => m.organization });
      }
    `);
    expect(out).toContain(
      'Model.hasMany(() => import("./Organization.js").then(m => m.default), {',
    );
    expect(out).toContain(
      'through: () => import("./Membership.js").then(m => m.default)',
    );
    expect(out).toContain("source: m => m.organization");
    expect(out).not.toContain('import Organization from "./Organization.js"');
    expect(out).not.toContain('import Membership from "./Membership.js"');
    // local join models (no import) stay as-is; other option keys untouched
    const local = await transform(`
      import Model from "@repo/orm";
      import Organization from "./Organization.js";
      class User extends Model.define("User", "users", {}).base() {
        organizations = Model.hasMany(Organization, { through: Membership, foreignKey: "user_id" });
      }
      class Membership {}
    `);
    expect(local).toContain("through: Membership");
    expect(local).toContain('foreignKey: "user_id"');
  });

  it("leaves hand-written thunks alone — they are not a supported form", async () => {
    const out = await transform(`
      import Model from "@repo/orm";
      import Booking from "./Booking.js";
      class X extends Model.define("X", "xs", {}).base() {
        bookings = Model.hasMany(() => Booking);
      }
    `);
    expect(out).toContain("Model.hasMany(() => Booking)");
    expect(out).toContain('import Booking from "./Booking.js"');
  });
});
