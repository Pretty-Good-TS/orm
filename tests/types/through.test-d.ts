import { describe, expectTypeOf, test } from "vitest";
import type * as Brand from "effect/Brand";
import type { ScopedTableQuery } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import {
  Feature,
  Membership,
  Organization,
  OrganizationFeature,
  User,
} from "../helpers/models.js";
import type { TestDatabase } from "../helpers/registry.js";

// Through associations at the type level: the handle carries the TARGET's
// full scope-call/serving surface, loadedness rides the same machinery as
// plain handles — but there is no native `.query` anchor (two-hop routing is
// not a single-table row filter).

describe("through association types", () => {
  test("lazy handles are promises of the target's records", async () => {
    const user = (await User.first())!;
    const organizations = await user.organizations;
    expectTypeOf(organizations[0]!.name).toEqualTypeOf<Column.Branded<string, "text">>();
    expectTypeOf(organizations[0]!.plan).toEqualTypeOf<Column.Branded<"free" | "pro", "text">>();
    const primary = await user.primaryOrganization;
    expectTypeOf(primary).toEqualTypeOf<
      Awaited<typeof user.primaryOrganization>
    >();
    // hasOne through is | undefined like any hasOne
    void primary?.name;
    // @ts-expect-error — not loaded: no synchronous access
    void user.organizations.map((o) => o.id);
  });

  test("includes(...) marks through branches loaded, distinct surface intact", async () => {
    const user = (await User.includes({ organizations: {} }).first())!;
    expectTypeOf(user.organizations.map((o) => o.name)).toEqualTypeOf<
      Column.Branded<string, "text">[]
    >();
    // awaiting the plain array returns it unchanged
    void (await user.organizations);
    const withPrimary = (await User.includes({
      primaryOrganization: {},
    }).first())!;
    void withPrimary.primaryOrganization?.name;
    // @ts-expect-error — loaded singular is still | undefined
    void withPrimary.primaryOrganization.name;
  });

  test("target scope calls chain, and scoped loads serve subsets", async () => {
    const user = (await User.includes({ organizations: {} }).first())!;
    expectTypeOf(user.organizations.pro().map((o) => o.id)).toEqualTypeOf<
      (Column.Branded<number, "int32"> & Brand.Brand<"orm/generated"> & Brand.Brand<"Organization.id"> & Brand.Brand<"orm/prop:id">)[]
    >();
    void user.organizations.byPlan("free");
    // @ts-expect-error — not a scope on Organization
    void user.organizations.admins();

    const scoped = (await User.includes({
      organizations: Organization.scopes.pro,
    }).first())!;
    // exact scoped access is served (synchronous)
    void scoped.organizations.pro().map((o) => o.id);
    // @ts-expect-error — the bare set is larger than what was loaded
    void scoped.organizations.map((o) => o.id);
  });

  test("through handles carry the native anchor, typed like plain ones", async () => {
    // The anchor speaks the TARGET's table — the join table only appears
    // inside the pre-applied subquery at runtime, so it never enters the
    // anchor's type.
    const user = (await User.first())!;
    expectTypeOf(user.organizations.query).toEqualTypeOf<
      ScopedTableQuery<TestDatabase, "organizations">
    >();
    // chained sub-handles keep the identical anchor
    expectTypeOf(user.organizations.pro().query).toEqualTypeOf<
      ScopedTableQuery<TestDatabase, "organizations">
    >();
    void user.organizations.query.select.selectAll().orderBy("organizations.id");
    void user.primaryOrganization?.query.update.set({ plan: "free" });
    // @ts-expect-error — a through anchor is scoped: no insert
    void user.organizations.query.insert;
    // @ts-expect-error — wrong table's column on the anchored builder
    void user.organizations.query.select.selectAll().where("users.role", "=", "x");
    const loaded = (await User.includes({ organizations: {} }).first())!;
    // the surface never flips with preload state
    expectTypeOf(loaded.organizations.query).toEqualTypeOf<
      ScopedTableQuery<TestDatabase, "organizations">
    >();
  });

  test("preload demands can require through branches", async () => {
    const serialize = (
      user: Preload.Resolved<typeof User, { organizations: {} }>,
    ) => user.organizations.map((o) => o.name);
    const loaded = (await User.includes({ organizations: {} }).first())!;
    void serialize(loaded);
    const bare = (await User.first())!;
    // @ts-expect-error — the demand is not loaded
    void serialize(bare);
  });

  test("doors must be belongsTo members and the path must reach the target", () => {
    class Team extends Model.define("Team", "teams", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            rosters = Association.hasMany(Roster, { inverse: (r) => r.team });
            players = Association.hasMany(Player, {
              through: Association.via(Roster, (r) => [r.team, r.player]),
            });
          },
      )
      .base() {}
    class Player extends Model.define("Player", "players", {
      id: Column.Int32,
    }).base() {}
    class Roster extends Model.define("Roster", "rosters", {
      id: Column.Int32,
      teamId: Column.Int32,
      playerId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            team = Association.belongsTo(Team);
            player = Association.belongsTo(Player);
          },
      )
      .base() {}
    const wrongExit = Association.via(Roster, (r) => [r.player, r.team]);
    // @ts-expect-error — the exit door targets Team, not Player
    void Association.hasMany(Player, { through: wrongExit });
    // @ts-expect-error — a column is not a door
    void Association.via(Roster, (r) => [r.team, r.id]);
    // @ts-expect-error — a hasMany member is not a door either
    void Association.via(Team, (t) => [t.rosters, t.rosters]);
    // @ts-expect-error — the retired bare-class form names no doors
    void Association.hasMany(Player, { through: Roster });
    // @ts-expect-error — an empty path has no hops
    void Association.hasMany(Player, { through: [] });
    void [Team, Player, Roster];
  });

  test("multi-hop paths must chain through a shared class", () => {
    // the multi-hop positive lives in the fixtures (User.features)
    void Association.hasMany(Feature, {
      through: [
        Association.via(Membership, (m) => [m.user, m.organization]),
        Association.via(OrganizationFeature, (of) => [of.organization, of.feature]),
      ],
    });
    const toOrganizations = Association.via(Membership, (m) => [m.user, m.organization]);
    const featureBothWays = Association.via(OrganizationFeature, (of) => [of.feature, of.feature]);
    const backToUsers = Association.via(Membership, (m) => [m.organization, m.user]);
    // @ts-expect-error — hop 1 exits at Organization, hop 2 enters at Feature
    void Association.hasMany(Feature, { through: [toOrganizations, featureBothWays] });
    // @ts-expect-error — the last hop must exit at the target (User ≠ Feature)
    void Association.hasMany(Feature, { through: [toOrganizations, backToUsers] });
  });

  test("a through member is not a valid inverse for a has side", () => {
    class Group extends Model.define("Group", "groups", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            seats = Association.hasMany(Seat, { inverse: (s) => s.group });
            people = Association.hasMany(Person, {
              through: Association.via(Seat, (s) => [s.group, s.person]),
            });
            // @ts-expect-error an inverse names a belongsTo or polymorphic member; a through member has no key of its own
            members = Association.hasMany(Person, { inverse: (p) => p.groups });
          },
      )
      .base() {}
    class Person extends Model.define("Person", "people", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            groups = Association.hasMany(Group, {
              through: Association.via(Seat, (s) => [s.person, s.group]),
            });
          },
      )
      .base() {}
    class Seat extends Model.define("Seat", "seats", {
      id: Column.Int32,
      groupId: Column.Int32,
      personId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            group = Association.belongsTo(Group);
            person = Association.belongsTo(Person);
          },
      )
      .base() {}
    void [Group, Person, Seat];
  });

  test("descriptor types name the target directly; hops are reusable values", () => {
    expectTypeOf<
      InstanceType<typeof User>["organizations"]
    >().toEqualTypeOf<Association.HasManyThrough<typeof Organization>>();
    expectTypeOf<
      InstanceType<typeof User>["primaryOrganization"]
    >().toEqualTypeOf<Association.HasOneThrough<typeof Organization, false>>();
    expectTypeOf<
      InstanceType<typeof User>["features"]
    >().toEqualTypeOf<Association.HasManyThrough<typeof Feature>>();
    expectTypeOf(
      Association.via(Membership, (m) => [m.user, m.organization]),
    ).toEqualTypeOf<
      Association.Via<typeof Membership, typeof User, typeof Organization>
    >();
  });
});
