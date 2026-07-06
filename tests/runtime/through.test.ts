import { beforeEach, describe, expect, it } from "vitest";
import Model from "../../src/Model.js";
import { codeSplit } from "../helpers/codeSplit.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { Membership, Organization, User, seed } from "../helpers/models.js";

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

  it("lazy-loads in ONE semi-join statement, distinct by target id", async () => {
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
        column: "id",
        op: "in",
        subquery: {
          model: "Membership",
          table: "memberships",
          select: "organization_id",
          conditions: [{ column: "user_id", op: "eq", value: 1 }],
        },
      },
    ]);
  });

  it("without the capability, the ORM lowers: split queries, same rows", async () => {
    const lowered = new FakeAdapter(seed(), {
      capabilities: { subqueryConditions: false },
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
      { column: "id", op: "in", value: [1, 2] },
    ]);

    // no join rows: the lowered in-list is empty and the ORM skips the
    // target round trip entirely
    lowered.tables["memberships"] = lowered.tables["memberships"]!.filter(
      (row) => row["user_id"] !== 2,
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

  it("hasOne through resolves a single target", async () => {
    const user = (await User.on(adapter).find(2))!;
    adapter.calls = [];
    const organization = (await user.primaryOrganization)!;
    expect(organization.id).toBe(1);
    expect(adapter.lastSelect().limit).toBe(1);
  });

  it("scope chains on a lazy through handle filter the target query", async () => {
    const user = (await User.on(adapter).find(1))!;
    adapter.calls = [];
    const pro = await user.organizations.pro();
    expect(pro.map((o) => o.id)).toEqual([1]);
    const conditions = adapter.lastSelect().conditions;
    expect(conditions).toHaveLength(2);
    expect(conditions[1]).toEqual({ column: "plan", op: "eq", value: "pro" });
  });

  it("preloads through the synthesized join-shaped include nodes", async () => {
    const user = (await User.on(adapter)
      .includes({ organizations: {} })
      .find(1))!;
    // the IR: a hasMany over the join table, one belongsTo child (the source)
    const node = adapter.lastSelect().includes[0]!;
    if (node.kind === "polymorphicBelongsTo") throw new Error("wrong kind");
    expect(node.key).toBe("organizations");
    expect(node.kind).toBe("hasMany");
    expect(node.table).toBe("memberships");
    expect(node.foreignKey).toBe("user_id");
    expect(node.children).toHaveLength(1);
    const source = node.children[0]!;
    if (source.kind === "polymorphicBelongsTo") throw new Error("wrong kind");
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

  it("preloaded hasOne through extracts a singular value", async () => {
    const user = (await User.on(adapter)
      .includes({ primaryOrganization: {} })
      .find(2))!;
    adapter.calls = [];
    expect(user.primaryOrganization!.id).toBe(1);
    expect(adapter.calls).toHaveLength(0);
  });

  it("scoped through preloads filter on the source hop and serve subsets", async () => {
    const user = (await User.on(adapter)
      .includes({ organizations: Organization.scopes.pro })
      .find(1))!;
    const node = adapter.lastSelect().includes[0]!;
    if (node.kind === "polymorphicBelongsTo") throw new Error("wrong kind");
    // scope expression and conditions ride the SOURCE node (target-space)
    expect(node.scope).toBeNull();
    expect(node.conditions).toEqual([]);
    const source = node.children[0]!;
    if (source.kind === "polymorphicBelongsTo") throw new Error("wrong kind");
    expect(source.scope).toEqual({ name: "pro", args: [] });
    expect(source.conditions).toEqual([
      { column: "plan", op: "eq", value: "pro" },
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

  it("a full-set preload serves scope chains in memory", async () => {
    const user = (await User.on(adapter)
      .includes({ organizations: {} })
      .find(1))!;
    adapter.calls = [];
    expect(user.organizations.pro().map((o) => o.id)).toEqual([1]);
    expect(user.organizations.byPlan("free").map((o) => o.id)).toEqual([2]);
    expect(adapter.calls).toHaveLength(0);
  });

  it("nested children ride the target, not the join model", async () => {
    const user = (await User.on(adapter)
      .includes({ organizations: { memberships: {} } })
      .find(2))!;
    adapter.calls = [];
    const [organization] = user.organizations;
    // Acme's memberships across ALL users, nested under the target
    expect(organization!.memberships.map((m) => m.id).sort()).toEqual([1, 3, 4]);
    expect(organization!.memberships[0]).toBeInstanceOf(Membership);
    expect(adapter.calls).toHaveLength(0);
  });

  it("record.include grows through loadedness after the fact", async () => {
    const user = (await User.on(adapter).find(1))!;
    const upgraded = await user.include({ organizations: {} });
    adapter.calls = [];
    expect(upgraded.organizations.map((o) => o.id).sort()).toEqual([1, 2]);
    expect(adapter.calls).toHaveLength(0);
  });

  it("the reverse direction works with an explicit source selector", async () => {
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

  it("through handles carry no native anchor", async () => {
    const user = (await User.on(adapter).find(1))!;
    expect(() => (user.organizations as any).query).toThrow(
      /no native anchor.*join table/s,
    );
    expect(() => (user.primaryOrganization as any).query).toThrow(
      /no native anchor/,
    );
    // ...on loaded handles too — the surface must not flip with preload state
    const loaded = (await User.on(adapter)
      .includes({ organizations: {} })
      .find(1))!;
    expect(() => (loaded.organizations as any).query).toThrow(
      /no native anchor/,
    );
  });

  it("an ambiguous hop (self-referential join table) demands explicit options", async () => {
    class Person extends Model.define("Person", "people", {
      id: Model.Number,
    }).base() {
      friends = Model.hasMany(Person, {
        through: Friendship,
        source: (f) => f.friend,
        foreignKey: "person_id",
      });
      // no options: both hops are ambiguous on Friendship
      broken = Model.hasMany(Person, { through: Friendship });
    }
    class Friendship extends Model.define("Friendship", "friendships", {
      id: Model.Number,
      personId: Model.Number,
      friendId: Model.Number,
    }).base() {
      person = Model.belongsTo(Person);
      friend = Model.belongsTo(Person);
    }
    const fake = new FakeAdapter({
      people: [{ id: 1 }, { id: 2 }, { id: 3 }],
      friendships: [
        { id: 1, person_id: 1, friend_id: 2 },
        { id: 2, person_id: 1, friend_id: 3 },
      ],
    });
    const person = (await Person.on(fake).find(1))!;
    expect((await person.friends).map((p) => p.id).sort()).toEqual([2, 3]);
    await expect(person.broken).rejects.toThrow(
      /"person" and "friend" both pointing at Person.*(source|foreignKey)/s,
    );
  });

  it("code-split join models and targets resolve through the emitted thunks", async () => {
    class Guild extends Model.define("Guild", "guilds", {
      id: Model.Number,
    }).base() {
      heroes = Model.hasMany(codeSplit(Hero), { through: codeSplit(GuildHero) });
    }
    class Hero extends Model.define("Hero", "heroes", {
      id: Model.Number,
    }).base() {}
    class GuildHero extends Model.define("GuildHero", "guild_heroes", {
      id: Model.Number,
      guildId: Model.Number,
      heroId: Model.Number,
    }).base() {
      guild = Model.belongsTo(Guild);
      // the source hop resolves via the sole not-yet-settled candidate
      hero = Model.belongsTo(codeSplit(Hero));
    }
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

  it("a source selector naming the wrong member errors descriptively", async () => {
    class Team extends Model.define("Team", "teams", {
      id: Model.Number,
    }).base() {
      rosters = Model.hasMany(Roster);
      players = Model.hasMany(Player, {
        through: Roster,
        source: ((r: any) => r.team) as any, // wrong: targets Team, not Player
      });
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
    void Roster;
    const fake = new FakeAdapter({
      teams: [{ id: 1 }],
      rosters: [{ id: 1, team_id: 1, player_id: 1 }],
      players: [{ id: 1 }],
    });
    const team = (await Team.on(fake).find(1))!;
    await expect(team.players).rejects.toThrow(
      /source "team" targets Team, not Player/,
    );
  });
});
