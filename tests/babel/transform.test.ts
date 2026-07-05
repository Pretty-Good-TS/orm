import { transformAsync } from "@babel/core";
import { describe, expect, it } from "vitest";
import plugin from "../../src/babel.js";

const transform = async (code: string) =>
  (await transformAsync(code, { plugins: [plugin], configFile: false }))!.code!;

describe("association code-splitting transform", () => {
  it("rewrites a default-import association thunk and removes the import", async () => {
    const out = await transform(`
      import Model from "@repo/orm";
      import Booking from "./Booking.js";
      export default class Bookable extends Model.define("Bookable", "bookables", {}).base() {
        bookings = Model.hasMany(() => Booking);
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
        bookings = Model.hasMany(() => Booking);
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
        user = Model.belongsTo(() => User, { inverse: (u) => u.profile });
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
        bookings = Model.hasMany(() => Booking);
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
        bookings = Model.hasMany(() => Booking);
      }
      helper();
    `);
    expect(out).toContain('import { helper } from "./models.js"');
    expect(out).toContain('import("./models.js").then(m => m.Booking)');
  });

  it("leaves non-association thunks, local classes, and other calls alone", async () => {
    const source = `
      import Model from "@repo/orm";
      const lazy = () => Something;
      class Something {}
      class Widget extends Model.define("Widget", "widgets", {}).base() {
        parts = Model.hasMany(() => Part);
      }
      class Part {}
      const other = someLib.hasMany(() => 42);
      const withParam = Model.hasMany((x) => x);
    `;
    const out = await transform(source);
    // local class targets (no import) are untouched
    expect(out).toContain("Model.hasMany(() => Part)");
    expect(out).toContain("const lazy = () => Something");
    expect(out).toContain("someLib.hasMany(() => 42)");
    expect(out).toContain("Model.hasMany(x => x)");
  });
});
