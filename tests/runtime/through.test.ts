import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { codeSplit } from "../helpers/codeSplit.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import {
  Feature,
  Membership,
  Organization,
  User,
  seed,
} from "../helpers/models.js";

// Many-to-many (`hasMany through`) and `hasOne through`. The through hop is
// two ordinary hops: owner → join table → target. Lazy loads make two round
// trips (`fk = id`, then `id IN (source fks)`); preloads ride SYNTHESIZED
// nested IncludeNodes (a hasMany over the join table with one belongsTo
// child), so adapters batch them with machinery they already have.

describe("through associations", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("lazy-loads in ONE semi-join statement, distinct by target id", async () => {
    const user = (await User.on(adapter).find(1))!;
    adapter.calls = [];
    const organizations = await user.organizations;
    // memberships 1 & 3 both point at organization 1 — the set stays distinct
    expect(organizations.map((o) => o.id).sort()).toEqual([1, 2]);
    expect(organizations[0]).toBeInstanceOf(Organization);
    // the adapter is subquery-capable: one statement, the join hop inline
    expect(adapter.selects().map((q) => q.table)).toEqual(["organizations"]);
    expect(adapter.lastSelect().conditions).toEqual([
      {
        operand: { column: "id" },
        op: "in",
        subquery: {
          model: "Membership",
          table: "memberships",
          select: "organization_id",
          conditions: [{ operand: { column: "user_id" }, op: "eq", value: 1 }],
        },
      },
    ]);
  });

  test("with the lower-uncorrelated-subqueries plugin mounted: split queries, same rows", async () => {
    const lowered = new FakeAdapter(seed(), {
      plugins: [lowerUncorrelatedSubqueries()],
    });
    const user = (await User.on(lowered).find(1))!;
    lowered.calls = [];
    const organizations = await user.organizations;
    expect(organizations.map((o) => o.id).sort()).toEqual([1, 2]);
    // the two-round-trip plan: join rows, then a LITERAL deduped in-list —
    // subquery IR never reached the adapter
    expect(lowered.selects().map((q) => q.table)).toEqual([
      "memberships",
      "organizations",
    ]);
    expect(lowered.lastSelect().conditions).toEqual([
      { operand: { column: "id" }, op: "in", value: [1, 2] },
    ]);

    // no join rows: the lowered in-list is empty and the ORM skips the
    // target round trip entirely
    lowered.tables["memberships"] = lowered.tables["memberships"]!.filter(
      (row) => row["user_id"] !== 2
    );
    const bare = (await User.on(lowered).find(2))!;
    lowered.calls = [];
    expect(await bare.organizations).toEqual([]);
    expect(await bare.primaryOrganization).toBeUndefined();
    expect(lowered.selects().map((q) => q.table)).toEqual([
      "memberships",
      "memberships",
    ]);
  });

  test("hasOne through resolves a single target", async () => {
    const user = (await User.on(adapter).find(2))!;
    adapter.calls = [];
    const organization = (await user.primaryOrganization)!;
    expect(organization.id).toBe(1);
    expect(adapter.lastSelect().limit).toBe(1);
  });

  test("scope chains on a lazy through handle filter the target query", async () => {
    const user = (await User.on(adapter).find(1))!;
    adapter.calls = [];
    const pro = await user.organizations.pro();
    expect(pro.map((o) => o.id)).toEqual([1]);
    const conditions = adapter.lastSelect().conditions;
    expect(conditions).toHaveLength(2);
    expect(json(conditions[1])).toEqual({
      and: [{ operand: { column: "plan" }, op: "eq", value: "pro" }],
    });
  });

  test("preloads through the synthesized join-shaped include nodes", async () => {
    const user = (await User.on(adapter)
      .includes({ organizations: {} })
      .find(1))!;
    // the IR: a hasMany over the join table, one belongsTo child (the source)
    const node = adapter.lastSelect().includes[0]!;
    if (node.kind === "polymorphicBelongsTo" || node.kind === "aggregate") throw new Error("wrong kind");
    expect(node.key).toBe("organizations");
    expect(node.kind).toBe("hasMany");
    expect(node.table).toBe("memberships");
    expect(node.foreignKey).toBe("user_id");
    expect(node.children).toHaveLength(1);
    const source = node.children[0]!;
    if (source.kind === "polymorphicBelongsTo" || source.kind === "aggregate") throw new Error("wrong kind");
    expect(source.kind).toBe("belongsTo");
    expect(source.key).toBe("organization");
    expect(source.table).toBe("organizations");
    expect(source.foreignKey).toBe("organization_id");

    adapter.calls = [];
    // loaded: synchronous, distinct, and no further adapter calls
    expect(user.organizations.map((o) => o.name).sort()).toEqual([
      "Acme",
      "Globex",
    ]);
    expect(user.organizations[0]).toBeInstanceOf(Organization);
    expect(adapter.calls).toHaveLength(0);
  });

  test("preloaded hasOne through extracts a singular value", async () => {
    const user = (await User.on(adapter)
      .includes({ primaryOrganization: {} })
      .find(2))!;
    adapter.calls = [];
    expect(user.primaryOrganization!.id).toBe(1);
    expect(adapter.calls).toHaveLength(0);
  });

  test("scoped through preloads filter on the source hop and serve subsets", async () => {
    const user = (await User.on(adapter)
      .includes({ organizations: Organization.scopes.pro })
      .find(1))!;
    const node = adapter.lastSelect().includes[0]!;
    if (node.kind === "polymorphicBelongsTo" || node.kind === "aggregate") throw new Error("wrong kind");
    // scope expression and conditions ride the SOURCE node (target-space)
    expect(node.scope).toBeNull();
    expect(node.conditions).toEqual([]);
    const source = node.children[0]!;
    if (source.kind === "polymorphicBelongsTo" || source.kind === "aggregate") throw new Error("wrong kind");
    expect(source.scope).toEqual({ name: "pro", args: [] });
    expect(json(source.conditions)).toEqual([
      { and: [{ operand: { column: "plan" }, op: "eq", value: "pro" }] },
    ]);

    adapter.calls = [];
    // the exact scoped access is served from the store
    expect(user.organizations.pro().map((o) => o.id)).toEqual([1]);
    expect(adapter.calls).toHaveLength(0);
    // the bare collection is a LARGER set than was loaded — lazy re-query
    const all = await user.organizations;
    expect(all.map((o) => o.id).sort()).toEqual([1, 2]);
    expect(adapter.calls.length).toBeGreaterThan(0);
  });

  test("a full-set preload serves scope chains in memory", async () => {
    const user = (await User.on(adapter)
      .includes({ organizations: {} })
      .find(1))!;
    adapter.calls = [];
    expect(user.organizations.pro().map((o) => o.id)).toEqual([1]);
    expect(user.organizations.byPlan("free").map((o) => o.id)).toEqual([2]);
    expect(adapter.calls).toHaveLength(0);
  });

  test("nested children ride the target, not the join model", async () => {
    const user = (await User.on(adapter)
      .includes({ organizations: { memberships: {} } })
      .find(2))!;
    adapter.calls = [];
    const [organization] = user.organizations;
    // Acme's memberships across ALL users, nested under the target
    expect(organization!.memberships.map((m) => m.id).sort()).toEqual([
      1, 3, 4,
    ]);
    expect(organization!.memberships[0]).toBeInstanceOf(Membership);
    expect(adapter.calls).toHaveLength(0);
  });

  test("record.include grows through loadedness after the fact", async () => {
    const user = (await User.on(adapter).find(1))!;
    const upgraded = await user.include({ organizations: {} });
    adapter.calls = [];
    expect(upgraded.organizations.map((o) => o.id).sort()).toEqual([1, 2]);
    expect(adapter.calls).toHaveLength(0);
  });

  test("the reverse direction works with an explicit source selector", async () => {
    const organization = (await Organization.on(adapter)
      .includes({ members: {} })
      .find(1))!;
    adapter.calls = [];
    expect(organization.members.map((u) => u.email).sort()).toEqual([
      "a@x.com",
      "b@x.com",
    ]);
    expect(adapter.calls).toHaveLength(0);
    // and lazily
    const lazy = (await Organization.on(adapter).find(1))!;
    expect((await lazy.members).map((u) => u.id).sort()).toEqual([1, 2]);
  });

  test("the native anchor pre-applies the semi-join condition", async () => {
    // A stub native surface: records what adapter.query receives. The real
    // SQL round trip lives in the integration suite; this pins the IR.
    const calls: [string, unknown][] = [];
    const anchored = Object.assign(Object.create(adapter), {
      query: (table: string, conditions?: unknown) => {
        calls.push([table, conditions]);
        return { anchoredAt: table };
      },
    });
    const user = (await User.on(anchored).find(1))!;
    const routing = {
      operand: { column: "id" },
      op: "in",
      subquery: {
        model: "Membership",
        table: "memberships",
        select: "organization_id",
        conditions: [{ operand: { column: "user_id" }, op: "eq", value: 1 }],
      },
    };
    expect((user.organizations as any).query).toEqual({
      anchoredAt: "organizations",
    });
    expect(calls[0]).toEqual(["organizations", [routing]]);
    // chained scopes ride after the routing, like every other anchor
    void (user.organizations as any).pro().query;
    expect(json(calls[1])).toEqual([
      "organizations",
      [routing, { and: [{ operand: { column: "plan" }, op: "eq", value: "pro" }] }],
    ]);
    // the singular form anchors identically (an anchor is a row filter)
    void (user.primaryOrganization as any).query;
    expect(calls[2]).toEqual(["organizations", [routing]]);
    // ...and a loaded handle's anchor is still the DATABASE, never the store
    const loaded = (await User.on(anchored)
      .includes({ organizations: {} })
      .find(1))!;
    void (loaded.organizations as any).query;
    expect(calls[3]).toEqual(["organizations", [routing]]);
  });

  test("the through anchor bypasses plugins: subquery IR goes to `query` inline", async () => {
    // FakeAdapter has no native surface at all — the plain-handle error
    const user = (await User.on(adapter).find(1))!;
    expect(() => (user.organizations as any).query).toThrow(
      /no native query surface/
    );
    // A mounted lower-uncorrelated-subqueries plugin does NOT intercept native anchors — they
    // execute later, outside statement dispatch. The semi-join subquery
    // reaches the native surface UN-lowered: `query`'s contract is
    // accepting the full condition IR inline.
    const calls: unknown[][] = [];
    const mounted = new FakeAdapter(seed(), { plugins: [lowerUncorrelatedSubqueries()] });
    const nativeOnly = Object.assign(Object.create(mounted), {
      query: (table: string, conditions?: unknown) => {
        calls.push([table, conditions]);
        return {};
      },
    });
    const viaNative = (await User.on(nativeOnly).find(1))!;
    void (viaNative.organizations as any).query;
    expect(JSON.stringify(calls[0])).toContain('"subquery"');
  });

  test("a self-referential join table routes by the declared doors", async () => {
    // Both doors target Person — only the walking order says which column
    // is which; nothing is inferred from the join model's shape.
    class Person extends Model.define("Person", "people", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            friends = Association.hasMany(Person, {
              through: Association.via(Friendship, (f) => [f.person, f.friend]),
            });
            // the same table walked in the other direction
            friendedBy = Association.hasMany(Person, {
              through: Association.via(Friendship, (f) => [f.friend, f.person]),
            });
          },
      )
      .base() {}
    class Friendship extends Model.define("Friendship", "friendships", {
      id: Column.Int32,
      personId: Column.Int32,
      friendId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            person = Association.belongsTo(Person);
            friend = Association.belongsTo(Person);
          },
      )
      .base() {}
    const fake = new FakeAdapter({
      people: [{ id: 1 }, { id: 2 }, { id: 3 }],
      friendships: [
        { id: 1, person_id: 1, friend_id: 2 },
        { id: 2, person_id: 1, friend_id: 3 },
        { id: 3, person_id: 2, friend_id: 1 },
      ],
    });
    const person = (await Person.on(fake).find(1))!;
    expect((await person.friends).map((p) => p.id).sort()).toEqual([2, 3]);
    expect((await person.friendedBy).map((p) => p.id)).toEqual([2]);
  });

  test("code-split hop models and targets resolve through the emitted thunks", async () => {
    class Guild extends Model.define("Guild", "guilds", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            heroes = Association.hasMany(codeSplit(Hero), {
              through: Association.via(codeSplit(GuildHero), (gh) => [gh.guild, gh.hero]),
            });
          },
      )
      .base() {}
    class Hero extends Model.define("Hero", "heroes", {
      id: Column.Int32,
    }).base() {}
    class GuildHero extends Model.define("GuildHero", "guild_heroes", {
      id: Column.Int32,
      guildId: Column.Int32,
      heroId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            guild = Association.belongsTo(Guild);
            // this door's own target is code-split too: fks derive from the
            // member, so an unsettled class delays validation, never routing
            hero = Association.belongsTo(codeSplit(Hero));
          },
      )
      .base() {}
    const fake = new FakeAdapter({
      guilds: [{ id: 1 }],
      heroes: [{ id: 1 }, { id: 2 }],
      guild_heroes: [
        { id: 1, guild_id: 1, hero_id: 1 },
        { id: 2, guild_id: 1, hero_id: 2 },
      ],
    });
    const guild = (await Guild.on(fake).find(1))!;
    expect((await guild.heroes).map((h) => h.id).sort()).toEqual([1, 2]);
    const preloaded = (await Guild.on(fake).includes({ heroes: {} }).find(1))!;
    expect(preloaded.heroes.map((h) => h.id).sort()).toEqual([1, 2]);
  });

  test("mis-declared doors error descriptively", async () => {
    class Team extends Model.define("Team", "teams", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            rosters = Association.hasMany(Roster, { inverse: (r) => r.team });
            players = Association.hasMany(Player, {
              // wrong: the exit door targets Team, not Player
              through: Association.via(Roster, ((r: any) => [
                r.team,
                r.team,
              ]) as any) as any,
            });
            captains = Association.hasMany(Player, {
              // wrong: a column is not a door
              through: Association.via(Roster, ((r: any) => [
                r.team,
                r.playerId,
              ]) as any) as any,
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
    void Roster;
    const fake = new FakeAdapter({
      teams: [{ id: 1 }],
      rosters: [{ id: 1, team_id: 1, player_id: 1 }],
      players: [{ id: 1 }],
    });
    const team = (await Team.on(fake).find(1))!;
    await expect(team.players).rejects.toThrow(
      /exit door "team" on Roster targets Team, not Player/
    );
    await expect(team.captains).rejects.toThrow(
      /exit door "playerId" is not a plain belongsTo on Roster/
    );
    // ...and the retired forms name the current one
    expect(() => Association.hasMany(Player, { through: Roster as any })).toThrow(
      /Association\.via/
    );
    expect(() => Association.hasMany(Player, { through: [] as any })).toThrow(
      /at least one/
    );
  });

  test("multi-hop: one statement, one nested subquery per hop", async () => {
    const user = (await User.on(adapter).find(1))!;
    adapter.calls = [];
    const features = await user.features;
    // org 1 has sso+audit, org 2 has sso — distinct across the shared class
    expect(features.map((f) => f.name).sort()).toEqual(["audit", "sso"]);
    expect(adapter.selects().map((q) => q.table)).toEqual(["features"]);
    expect(adapter.lastSelect().conditions).toEqual([
      {
        operand: { column: "id" },
        op: "in",
        subquery: {
          model: "OrganizationFeature",
          table: "organization_features",
          select: "feature_id",
          conditions: [
            {
              operand: { column: "organization_id" },
              op: "in",
              subquery: {
                model: "Membership",
                table: "memberships",
                select: "organization_id",
                conditions: [{ operand: { column: "user_id" }, op: "eq", value: 1 }],
              },
            },
          ],
        },
      },
    ]);
    // chained scopes still ride the target
    expect((await user.features.stable()).map((f) => f.name)).toEqual(["sso"]);
  });

  test("multi-hop lowers innermost-first through the lower-uncorrelated-subqueries plugin", async () => {
    const lowered = new FakeAdapter(seed(), {
      plugins: [lowerUncorrelatedSubqueries()],
    });
    const user = (await User.on(lowered).find(1))!;
    lowered.calls = [];
    const features = await user.features;
    expect(features.map((f) => f.id).sort()).toEqual([1, 2]);
    expect(lowered.selects().map((q) => q.table)).toEqual([
      "memberships",
      "organization_features",
      "features",
    ]);
    expect(lowered.lastSelect().conditions).toEqual([
      { operand: { column: "id" }, op: "in", value: [1, 2] },
    ]);
  });

  test("multi-hop preloads nest one node pair per hop and extract distinct targets", async () => {
    const user = (await User.on(adapter).includes({ features: {} }).find(1))!;
    // hop 1: memberships entered by user_id
    const node = adapter.lastSelect().includes[0]!;
    if (node.kind === "polymorphicBelongsTo" || node.kind === "aggregate") throw new Error("wrong kind");
    expect([node.key, node.table, node.foreignKey]).toEqual([
      "features",
      "memberships",
      "user_id",
    ]);
    // shared class: organization rows, carrying hop 2's join rows
    const shared = node.children[0]!;
    if (shared.kind === "polymorphicBelongsTo" || shared.kind === "aggregate") throw new Error("wrong kind");
    expect([shared.key, shared.kind, shared.table, shared.foreignKey]).toEqual([
      "organization",
      "belongsTo",
      "organizations",
      "organization_id",
    ]);
    const hop2 = shared.children[0]!;
    if (hop2.kind === "polymorphicBelongsTo" || hop2.kind === "aggregate") throw new Error("wrong kind");
    expect([hop2.key, hop2.kind, hop2.foreignKey]).toEqual([
      "organization_features",
      "hasMany",
      "organization_id",
    ]);
    const target = hop2.children[0]!;
    if (target.kind === "polymorphicBelongsTo" || target.kind === "aggregate") throw new Error("wrong kind");
    expect([target.key, target.kind, target.table, target.foreignKey]).toEqual([
      "feature",
      "belongsTo",
      "features",
      "feature_id",
    ]);

    adapter.calls = [];
    expect(user.features.map((f) => f.name).sort()).toEqual(["audit", "sso"]);
    expect(user.features.stable().map((f) => f.name)).toEqual(["sso"]);
    expect(adapter.calls).toHaveLength(0);
  });

  test("scoped multi-hop includes filter on the target node and serve subsets", async () => {
    const user = (await User.on(adapter)
      .includes({ features: Feature.scopes.stable })
      .find(1))!;
    adapter.calls = [];
    expect(user.features.stable().map((f) => f.id)).toEqual([1]);
    expect(adapter.calls).toHaveLength(0);
    // the bare set is larger than what was loaded — lazy re-query
    expect((await user.features).map((f) => f.id).sort()).toEqual([1, 2]);
    expect(adapter.calls.length).toBeGreaterThan(0);
  });

  test("multi-hop .some nests one subquery per hop", async () => {
    // both users reach org 1's beta "audit" feature...
    const withBeta = await User.on(adapter)
      .where((u) => u.features.some((f) => f.beta.eq(true)))
      .all();
    expect(withBeta.map((u) => u.id)).toEqual([1, 2]);
    // ...and nobody reaches org 3's "api"
    const withApi = await User.on(adapter)
      .where((u) => u.features.some((f) => f.name.eq("api")))
      .all();
    expect(withApi).toEqual([]);
    const conditions = adapter.lastSelect().conditions[0]!;
    // owner side outermost, target level innermost
    expect(JSON.stringify(conditions)).toContain('"table":"memberships"');
    expect(JSON.stringify(conditions)).toContain(
      '"table":"organization_features"'
    );
    expect(JSON.stringify(conditions)).toContain('"table":"features"');
  });
});
