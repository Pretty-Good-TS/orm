import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import { Membership, Organization, User } from "../helpers/models.js";

// Through associations at the type level: the handle carries the TARGET's
// full scope-call/serving surface, loadedness rides the same machinery as
// plain handles — but there is no native `.query` anchor (two-hop routing is
// not a single-table row filter).

describe("through association types", () => {
  test("lazy handles are promises of the target's records", async () => {
    const user = (await User.first())!;
    const organizations = await user.organizations;
    expectTypeOf(organizations[0]!.name).toEqualTypeOf<string>();
    expectTypeOf(organizations[0]!.plan).toEqualTypeOf<"free" | "pro">();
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
      string[]
    >();
    // still awaitable (LoadedMany is also a promise)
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
      number[]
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

  test("through handles carry no native query anchor; plain handles do", async () => {
    const user = (await User.first())!;
    void user.paymentMethods.query; // positive control: plain hasMany
    // @ts-expect-error — no anchor on a through handle
    void user.organizations.query;
    // @ts-expect-error — nor on its chained sub-handles
    void user.organizations.pro().query;
    // @ts-expect-error — nor on the singular form
    void user.primaryOrganization.query;
    const loaded = (await User.includes({ organizations: {} }).first())!;
    // @ts-expect-error — nor when loaded: the surface never flips
    void loaded.organizations.query;
  });

  test("preload demands can require through branches", async () => {
    const serialize = (
      user: Model.Preload.Resolved<typeof User, { organizations: {} }>,
    ) => user.organizations.map((o) => o.name);
    const loaded = (await User.includes({ organizations: {} }).first())!;
    void serialize(loaded);
    const bare = (await User.first())!;
    // @ts-expect-error — the demand is not loaded
    void serialize(bare);
  });

  test("the source selector only accepts a belongsTo targeting the target", () => {
    class Team extends Model.define("Team", "teams", {
      id: Model.Number,
    }).base() {
      rosters = Model.hasMany(Roster);
      players = Model.hasMany(Player, {
        through: Roster,
        source: (r) => r.player,
      });
      // @ts-expect-error — `team` targets Team, not Player
      bad1 = Model.hasMany(Player, { through: Roster, source: (r) => r.team });
      // @ts-expect-error — a column is not a source
      bad2 = Model.hasMany(Player, { through: Roster, source: (r) => r.id });
      // @ts-expect-error — `as` does not combine with `through`
      bad3 = Model.hasMany(Player, { through: Roster, as: (p: any) => p.x });
    }
    class Player extends Model.define("Player", "players", {
      id: Model.Number,
    }).base() {}
    class Roster extends Model.define("Roster", "rosters", {
      id: Model.Number,
      teamId: Model.Number,
      playerId: Model.Number,
    }).base() {
      team = Model.belongsTo(Team, { inverse: (t) => t.rosters });
      player = Model.belongsTo(Player);
    }
    void [Team, Player, Roster];
  });

  test("a through member is not a valid inverse for a belongsTo", () => {
    class Group extends Model.define("Group", "groups", {
      id: Model.Number,
    }).base() {
      people = Model.hasMany(Person, { through: Seat });
    }
    class Person extends Model.define("Person", "people", {
      id: Model.Number,
    }).base() {
      // @ts-expect-error — inverses land on plain has-side members only
      group = Model.belongsTo(Group, { inverse: (g) => g.people });
    }
    class Seat extends Model.define("Seat", "seats", {
      id: Model.Number,
      groupId: Model.Number,
      personId: Model.Number,
    }).base() {
      person = Model.belongsTo(Person);
    }
    void [Group, Person, Seat];
  });

  test("descriptor types name the target and join directly", () => {
    expectTypeOf<
      InstanceType<typeof User>["organizations"]
    >().toEqualTypeOf<
      Model.HasManyThrough<typeof Organization, typeof Membership>
    >();
    expectTypeOf<
      InstanceType<typeof User>["primaryOrganization"]
    >().toEqualTypeOf<
      Model.HasOneThrough<typeof Organization, typeof Membership>
    >();
  });
});
