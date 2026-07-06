import { Kysely, sql } from "kysely";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { codeSplit } from "../helpers/codeSplit.js";
import { pgliteDialect } from "../helpers/PGliteDialect.js";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Orm from "../../src/Orm.js";
import {
  Charge,
  Note,
  Organization,
  PaymentMethod,
  Profile,
  User,
  seed,
} from "../helpers/models.js";

// The isomorphism proof rig: kysely over in-process PGlite (real Postgres,
// no server, no Node-only APIs in core).
let db: Kysely<any>;
let adapter: KyselyAdapter;

const resetTables = async () => {
  await db.deleteFrom("notes").execute();
  await db.deleteFrom("charges").execute();
  await db.deleteFrom("payment_methods").execute();
  await db.deleteFrom("profiles").execute();
  await db.deleteFrom("memberships").execute();
  await db.deleteFrom("organizations").execute();
  await db.deleteFrom("users").execute();
  for (const [table, rows] of Object.entries(seed()))
    for (const row of rows) await db.insertInto(table).values(row).execute();
};

beforeAll(async () => {
  db = new Kysely({ dialect: pgliteDialect() });
  await sql`create table users (
    id integer primary key,
    email text not null,
    role text not null
  )`.execute(db);
  await sql`create table profiles (
    id integer primary key,
    user_id integer not null references users(id),
    bio text
  )`.execute(db);
  await sql`create table payment_methods (
    id integer primary key,
    user_id integer not null references users(id),
    kind text not null,
    status text not null,
    charges_count integer not null default 0
  )`.execute(db);
  await sql`create table charges (
    id integer primary key,
    payment_method_id integer not null references payment_methods(id),
    amount integer not null
  )`.execute(db);
  await sql`create table notes (
    id integer primary key,
    subject_type text,
    subject_id integer,
    body text not null
  )`.execute(db);
  await sql`create table organizations (
    id integer primary key,
    name text not null,
    plan text not null
  )`.execute(db);
  await sql`create table memberships (
    id integer primary key,
    user_id integer not null references users(id),
    organization_id integer not null references organizations(id),
    role text not null
  )`.execute(db);
  adapter = new KyselyAdapter(db);
  await resetTables();
}, 60000);

afterAll(async () => {
  await db?.destroy();
});

afterEach(() => {
  Orm.configure({ adapter: undefined });
});

describe("kysely + PGlite integration", () => {
  it("round-trips: raw inserts, ORM queries, decoded records", async () => {
    const user = await User.on(adapter).findBy({ email: "a@x.com" });
    expect(user).toBeDefined();
    expect(user!.id).toBe(1);
    expect(user!.role).toBe("admin");
    expect(typeof user!.id).toBe("number");
  });

  it("where, expression builder, order, limit against real SQL", async () => {
    const busyCards = await PaymentMethod.on(adapter)
      .where({ kind: "card" })
      .where((pm) => pm.chargesCount.gt(5))
      .all();
    expect(busyCards.map((m) => m.id)).toEqual([1]);

    const ordered = await PaymentMethod.on(adapter)
      .order((pm) => pm.chargesCount, "desc")
      .limit(2)
      .all();
    expect(ordered.map((m) => m.chargesCount)).toEqual([10, 7]);

    const like = await User.on(adapter)
      .where((u) => u.email.like("a@%"))
      .all();
    expect(like.map((u) => u.email)).toEqual(["a@x.com"]);

    const grouped = await PaymentMethod.on(adapter)
      .where((pm) =>
        Model.or(pm.status.eq("expired"), pm.chargesCount.gte(10)),
      )
      .all();
    expect(grouped.map((m) => m.id).sort()).toEqual([1, 2, 4]);
  });

  it("batched includes: nested tree in level-batched queries", async () => {
    const users = await User.on(adapter)
      .includes({ paymentMethods: { charges: {} }, profile: {} })
      .order((u) => u.id)
      .all();
    expect(users).toHaveLength(2);
    const [a, b] = users;
    expect(a!.paymentMethods.map((m) => m.id).sort()).toEqual([1, 2, 3]);
    expect(
      a!.paymentMethods.find((m) => m.id === 1)!.charges.map((c) => c.amount).sort((x, y) => x - y),
    ).toEqual([50, 100]);
    expect(a!.profile?.bio).toBe("hi");
    expect(b!.paymentMethods.map((m) => m.id)).toEqual([4]);
    expect(b!.profile).toBeUndefined();
  });

  it("scoped includes fetch the union in SQL and serve subsets", async () => {
    const user = await User.on(adapter)
      .includes({
        paymentMethods: Model.scoped(
          Model.or(PaymentMethod.scopes.cards, PaymentMethod.scopes.byKind("bank")),
          { charges: {} },
        ),
      })
      .find(1);
    expect(user!.paymentMethods.cards().map((m) => m.id).sort()).toEqual([1, 2]);
    expect(user!.paymentMethods.byKind("bank").map((m) => m.id)).toEqual([3]);
    const full = await user!.paymentMethods;
    expect(full).toHaveLength(3);
  });

  it("lazy loads route through the record's adapter", async () => {
    const charge = await Charge.on(adapter).find(1);
    const method = await charge!.paymentMethod;
    expect(method.kind).toBe("card");
    const owner = await method.user;
    expect(owner.email).toBe("a@x.com");
  });

  it("through associations round-trip lazily and preloaded on real SQL", async () => {
    // lazy: join rows, then `id IN (source fks)` — distinct despite the
    // duplicate membership (user 1 → organization 1 twice in seed)
    const user = await User.on(adapter).find(1);
    const organizations = await user!.organizations;
    expect(organizations.map((o) => o.id).sort()).toEqual([1, 2]);
    expect(organizations[0]!.plan).toMatch(/^(free|pro)$/);
    const primary = await user!.primaryOrganization;
    expect([1, 2]).toContain(primary!.id);

    // preloaded: the synthesized join-shaped nodes batch on SQL
    const loaded = await User.on(adapter)
      .includes({ organizations: { memberships: {} } })
      .find(1);
    expect(loaded!.organizations.map((o) => o.name).sort()).toEqual([
      "Acme",
      "Globex",
    ]);
    const acme = loaded!.organizations.find((o) => o.id === 1)!;
    expect(acme.memberships.map((m) => m.id).sort()).toEqual([1, 3, 4]);

    // scoped through include: filtered on the source hop, served exactly
    const scoped = await User.on(adapter)
      .includes({ organizations: Organization.scopes.pro })
      .find(1);
    expect(scoped!.organizations.pro().map((o) => o.id)).toEqual([1]);

    // the reverse direction, explicit source selector
    const acmeMembers = await Organization.on(adapter)
      .includes({ members: {} })
      .find(1);
    expect(acmeMembers!.members.map((u) => u.email).sort()).toEqual([
      "a@x.com",
      "b@x.com",
    ]);
  });

  it("existence filters compile to semi-join subqueries on real SQL", async () => {
    // hasMany, with a builder filter
    const busyOwners = await User.on(adapter)
      .where((u) => u.paymentMethods.some((pm) => pm.chargesCount.gt(9)))
      .all();
    expect(busyOwners.map((u) => u.id)).toEqual([1]);
    // none(filter): user 2 has no card
    const cardless = await User.on(adapter)
      .where((u) => u.paymentMethods.none(PaymentMethod.scopes.cards))
      .all();
    expect(cardless.map((u) => u.id)).toEqual([2]);
    // through: one nested subquery per hop, on one SQL statement
    const proMembers = await User.on(adapter)
      .where((u) => u.organizations.some(Organization.scopes.pro))
      .all();
    expect(proMembers.map((u) => u.id).sort()).toEqual([1, 2]);
    // `as`-declared: the type condition rides inside the subquery
    const shortNoted = await User.on(adapter)
      .where((u) => u.notes.some(Note.scopes.short))
      .all();
    expect(shortNoted.map((u) => u.id)).toEqual([1]);
    // and count/exists ride the same conditions
    expect(
      await User.on(adapter)
        .where((u) => u.organizations.some(Organization.scopes.pro))
        .count(),
    ).toBe(2);

    // composes into hand-written queries: the subquery travels through
    // relation.filter like any condition (`as any` because this program
    // deliberately registers no adapter type — the registry fixture owns
    // the typed assertions)
    Orm.configure({ adapter });
    const filtered = User.where((u) =>
      u.paymentMethods.some((pm) => pm.chargesCount.gt(9)),
    ) as any;
    const rows = await adapter.db
      .selectFrom("users")
      .selectAll()
      .where(filtered.filter)
      .execute();
    expect(rows.map((r: any) => r.id)).toEqual([1]);
  });

  it("count / updateAll / deleteAll", async () => {
    expect(await PaymentMethod.on(adapter).count()).toBe(4);
    expect(
      await PaymentMethod.on(adapter).where({ kind: "bank" }).updateAll({
        status: "ok",
      }),
    ).toBe(2);
    expect(
      await PaymentMethod.on(adapter).where({ status: "ok" }).count(),
    ).toBe(3);
    expect(
      await Charge.on(adapter).where((c) => c.amount.lt(60)).deleteAll(),
    ).toBe(2);
    expect(await Charge.on(adapter).count()).toBe(1);
    await resetTables();
  });

  it("transactions: commit persists, rollback reverts, routing works", async () => {
    Orm.configure({ adapter });
    await Orm.transaction(async (tx) => {
      await PaymentMethod.on(tx).where({ id: 1 }).updateAll({ status: "expired" });
      // visible inside the tx
      const inside = await PaymentMethod.on(tx).find(1);
      expect(inside!.status).toBe("expired");
    });
    const committed = await PaymentMethod.on(adapter).find(1);
    expect(committed!.status).toBe("expired");

    await expect(
      Orm.transaction(async (tx) => {
        await PaymentMethod.on(tx).where({ id: 1 }).updateAll({ status: "ok" });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const rolledBack = await PaymentMethod.on(adapter).find(1);
    expect(rolledBack!.status).toBe("expired");
    await resetTables();
  });

  it("a tx-loaded record refuses lazy loads after completion", async () => {
    Orm.configure({ adapter });
    const leaked = await Orm.transaction(async (tx) => User.on(tx).find(1));
    await expect(async () => {
      await leaked!.paymentMethods;
    }).rejects.toThrow(/transaction has completed/);
  });

  it("count honors limit/offset via a bounded subquery", async () => {
    expect(await PaymentMethod.on(adapter).limit(2).count()).toBe(2);
    expect(await PaymentMethod.on(adapter).offset(3).count()).toBe(1);
    expect(await PaymentMethod.on(adapter).count()).toBe(4);
  });

  it("nested transactions join the current one instead of crashing", async () => {
    Orm.configure({ adapter });
    await Orm.transaction(async (tx) => {
      await tx.transaction!(async (nested) => {
        await PaymentMethod.on(nested).where({ id: 1 }).updateAll({
          status: "expired",
        });
      });
      const inside = await PaymentMethod.on(tx).find(1);
      expect(inside!.status).toBe("expired");
    });
    await resetTables();
    // and directly on the adapter: a tx-scoped KyselyAdapter joins too
    await adapter.transaction(async (outer) => {
      await outer.transaction!(async (inner) => {
        expect(await inner.count({
          type: "select",
          model: "User",
          table: "users",
          conditions: [],
          order: [],
          includes: [],
        })).toBe(2);
      });
    });
  });

  it("SQL and the in-memory matcher agree on NOT over NULL columns", async () => {
    class TagUser extends Model.define("TagUser", "tag_users", {
      id: Model.Number,
    }).base() {
      notes = Model.hasMany(TagNote, { foreignKey: "user_id" });
    }
    class TagNote extends Model.define("TagNote", "tag_notes", {
      id: Model.Number,
      userId: Model.Number,
      tag: Model.Nullable(Model.String),
    })
      .scope({
        notX: (q) => q.where((n) => Model.not(n.tag.eq("x"))),
        untagged: (q) => q.where({ tag: null }),
      })
      .base() {}
    await sql`create table tag_users (id integer primary key)`.execute(db);
    await sql`create table tag_notes (
      id integer primary key,
      user_id integer not null,
      tag text
    )`.execute(db);
    await db.insertInto("tag_users").values({ id: 1 }).execute();
    for (const row of [
      { id: 1, user_id: 1, tag: "x" },
      { id: 2, user_id: 1, tag: "y" },
      { id: 3, user_id: 1, tag: null },
    ])
      await db.insertInto("tag_notes").values(row).execute();

    // lazy path — evaluated by Postgres (NULL row excluded by NOT)
    const lazyUser = await TagUser.on(adapter).find(1);
    const viaSql = await lazyUser!.notes.notX();
    expect(viaSql.map((n) => n.id)).toEqual([2]);
    // served path — evaluated by the matcher from the full preloaded set
    const loadedUser = await TagUser.on(adapter).includes({ notes: {} }).find(1);
    const viaMatcher = loadedUser!.notes.notX();
    expect(viaMatcher.map((n) => n.id)).toEqual([2]);
    // and the eq-null ≡ IS NULL definition agrees both ways too
    expect((await lazyUser!.notes.untagged()).map((n) => n.id)).toEqual([3]);
    expect(loadedUser!.notes.untagged().map((n) => n.id)).toEqual([3]);
  });

  it("polymorphic belongsTo round-trips lazily and preloaded", async () => {
    const notes = await Note.on(adapter).includes({ subject: {} }).find(1, 2, 5);
    const user = notes[0]!.subject;
    if (!Model.is(user, User)) throw new Error("expected a User");
    expect(user.email).toBe("a@x.com");
    const method = notes[1]!.subject;
    if (!Model.is(method, PaymentMethod))
      throw new Error("expected a PaymentMethod");
    expect(method.kind).toBe("card");
    expect(notes[2]!.subject).toBeUndefined();
    // lazy agrees
    const lazy = (await Note.on(adapter).find(2))!;
    expect(Model.is(await lazy.subject, PaymentMethod)).toBe(true);
  });

  it("single-column polymorphic layouts round-trip on real SQL", async () => {
    class PolyOwner extends Model.define("PolyOwner", "poly_owners", {
      id: Model.Number,
      name: Model.String,
    }).base() {
      stickers = Model.hasMany(PolySticker, { as: (s) => s.subject });
      badges = Model.hasMany(PolyBadge, { as: (b) => b.subject });
    }
    class PolySticker extends Model.define("PolySticker", "poly_stickers", {
      id: Model.Number,
      label: Model.String,
    }).base() {
      subject = Model.belongsTo([PolyOwner], { layout: "delimited" });
    }
    class PolyBadge extends Model.define("PolyBadge", "poly_badges", {
      id: Model.Number,
      label: Model.String,
    }).base() {
      subject = Model.belongsTo([PolyOwner], { layout: "json" });
    }
    await sql`create table poly_owners (id integer primary key, name text not null)`.execute(db);
    await sql`create table poly_stickers (
      id integer primary key,
      subject_ref text,
      label text not null
    )`.execute(db);
    await sql`create table poly_badges (
      id integer primary key,
      subject_ref jsonb,
      label text not null
    )`.execute(db);
    await db.insertInto("poly_owners").values({ id: 1, name: "a" }).execute();
    await db.insertInto("poly_owners").values({ id: 2, name: "b" }).execute();
    for (const row of [
      { id: 1, subject_ref: "PolyOwner:1", label: "s1" },
      { id: 2, subject_ref: "PolyOwner:2", label: "s2" },
      { id: 3, subject_ref: null, label: "orphan" },
    ])
      await db.insertInto("poly_stickers").values(row).execute();
    for (const row of [
      // authored with the "wrong" key order — jsonb equality is semantic
      { id: 1, subject_ref: JSON.stringify({ id: 1, type: "PolyOwner" }), label: "gold" },
      { id: 2, subject_ref: JSON.stringify({ type: "PolyOwner", id: 2 }), label: "silver" },
    ])
      await db.insertInto("poly_badges").values(row).execute();

    // delimited: poly side, both directions
    const sticker = (await PolySticker.on(adapter)
      .includes({ subject: {} })
      .find(1))!;
    expect(Model.is(sticker.subject, PolyOwner)).toBe(true);
    expect(sticker.subject.id).toBe(1); // text ref id restored to number
    const owner = (await PolyOwner.on(adapter).find(2))!;
    expect((await owner.stickers).map((s) => s.label)).toEqual(["s2"]);
    const preloadedOwner = (await PolyOwner.on(adapter)
      .includes({ stickers: {} })
      .find(1))!;
    expect(preloadedOwner.stickers.map((s) => s.label)).toEqual(["s1"]);
    // handle .query routes single-column refs as whole-ref equality
    const anchored = await (owner.stickers as any).query.select
      .selectAll()
      .execute();
    expect(anchored.map((s: any) => s.label)).toEqual(["s2"]);

    // json: whole-object jsonb equality lazily, ref batching preloaded
    expect((await owner.badges).map((b) => b.label)).toEqual(["silver"]);
    const withBadges = (await PolyOwner.on(adapter)
      .includes({ badges: {} })
      .find(1))!;
    expect(withBadges.badges.map((b) => b.label)).toEqual(["gold"]);
    const badge = (await PolyBadge.on(adapter).includes({ subject: {} }).find(2))!;
    expect(Model.is(badge.subject, PolyOwner)).toBe(true);
    expect(badge.subject.name).toBe("b");
  });

  it("`as`-declared associations filter by the type column in SQL", async () => {
    // User 1 and PaymentMethod 1 share subject_id = 1 in notes.
    const user = (await User.on(adapter).includes({ notes: {} }).find(1))!;
    expect(user.notes.map((n) => n.id).sort()).toEqual([1, 3]);
    const method = (await PaymentMethod.on(adapter).find(1))!;
    expect((await method.notes).map((n) => n.id)).toEqual([2]);
    // scoped preload through `as` serves the subset without re-querying
    const scoped = (await PaymentMethod.on(adapter)
      .includes({ notes: Note.scopes.short })
      .find(1))!;
    expect(scoped.notes.short().map((n) => n.id)).toEqual([2]);
  });

  it("a relation composes into a hand-written kysely query", async () => {
    const admins = await db
      .selectFrom("users")
      .where(adapter.filter(User.admins()))
      .selectAll()
      .execute();
    expect(admins.map((r: any) => r.email)).toEqual(["a@x.com"]);
    // scope args and chained wheres travel too
    const rows = await db
      .selectFrom("payment_methods")
      .where(adapter.filter(PaymentMethod.byKind("card").ok()))
      .selectAll()
      .execute();
    expect(rows.map((r: any) => r.id)).toEqual([1]);
  });

  it("composed filters qualify columns, so joins stay unambiguous", async () => {
    // `id` exists on both joined tables — unqualified it would be ambiguous.
    const rows = await db
      .selectFrom("users")
      .innerJoin("payment_methods", "payment_methods.user_id", "users.id")
      .where(adapter.filter(User.where({ id: [1, 2] })))
      .where(adapter.filter(PaymentMethod.byKind("bank")))
      .select("payment_methods.id as pm_id")
      .orderBy("pm_id")
      .execute();
    expect(rows.map((r: any) => r.pm_id)).toEqual([3, 4]);
  });

  it("an unfiltered relation composes to TRUE", async () => {
    const rows = await db
      .selectFrom("users")
      .where(adapter.filter(User.relation()))
      .selectAll()
      .execute();
    expect(rows).toHaveLength(2);
  });

  it("relation.filter composes without naming the adapter", async () => {
    Orm.configure({ adapter });
    // Untyped in this program — the typed surface is asserted in
    // tests/registry/fixture.
    const admins = await db
      .selectFrom("users")
      .where((User.admins() as any).filter)
      .selectAll()
      .execute();
    expect(admins.map((r: any) => r.email)).toEqual(["a@x.com"]);
    // an unfiltered relation still compiles to TRUE
    const everyone = await db
      .selectFrom("users")
      .where((User.relation() as any).filter)
      .selectAll()
      .execute();
    expect(everyone).toHaveLength(2);
  });

  it("filterAs qualifies by the alias: one predicate per occurrence", async () => {
    Orm.configure({ adapter });
    const rows = await db
      .selectFrom("users as u")
      .where((User.admins() as any).filterAs("u"))
      .selectAll()
      .execute();
    expect(rows.map((r: any) => r.email)).toEqual(["a@x.com"]);
    // self-join: the same table bound twice, each alias with its own filter
    const combos = await db
      .selectFrom("payment_methods as card")
      .innerJoin("payment_methods as bank", "bank.user_id", "card.user_id")
      .where((PaymentMethod.byKind("card") as any).filterAs("card"))
      .where((PaymentMethod.byKind("bank") as any).filterAs("bank"))
      .select(["card.id as card_id", "bank.id as bank_id"])
      .orderBy("card_id")
      .execute();
    expect(combos.map((r: any) => [r.card_id, r.bank_id])).toEqual([
      [1, 3],
      [2, 3],
    ]);
  });

  it("Model.cols / Model.alias evaluate to qualified snake refs and run", async () => {
    expect(User.cols.email).toBe("users.email");
    expect(PaymentMethod.cols.chargesCount).toBe(
      "payment_methods.charges_count",
    );
    const u = User.alias("u");
    expect(u.from).toBe("users as u");
    expect(u.name).toBe("u");
    expect(u.cols.id).toBe("u.id");
    // a composed query with zero raw strings: refs, tables, and predicate
    // all come from model space
    Orm.configure({ adapter });
    const rows = await db
      .selectFrom(User.table)
      .innerJoin(PaymentMethod.table, PaymentMethod.cols.userId, User.cols.id)
      .where((User.admins() as any).filter)
      .orderBy(PaymentMethod.cols.chargesCount, "desc")
      .select(PaymentMethod.cols.id)
      .execute();
    expect(rows.map((r: any) => r.id)).toEqual([1, 3, 2]);
  });

  it("the transaction guard passes the adapter's own surface through", async () => {
    Orm.configure({ adapter });
    await Orm.transaction(async (tx) => {
      // No Registry augmentation in this program, so tx is typed as the plain
      // Adapter — but the runtime surface must be the concrete adapter's
      // (prototype delegation), scoped to the transaction connection.
      const ktx = tx as KyselyAdapter;
      const rows = await ktx.db
        .selectFrom("users")
        .where(ktx.filter(User.admins()))
        .selectAll()
        .execute();
      expect(rows.map((r: any) => r.email)).toEqual(["a@x.com"]);
    });
  });

  it("Model.query surfaces the adapter's native builders", async () => {
    Orm.configure({ adapter });
    try {
      // Untyped in this program — the Registry is augmented per-app; the
      // typed surface is asserted in tests/registry/fixture.
      const q = (User as any).query;
      const admins = await q.select
        .selectAll()
        .where("users.role", "=", "admin")
        .execute();
      expect(admins.map((r: any) => r.email)).toEqual(["a@x.com"]);
      await q.update.set({ role: "admin" }).where("users.id", "=", 2).execute();
      expect((await User.on(adapter).find(2))!.role).toBe("admin");
      await q.insert.values({ id: 3, email: "c@x.com", role: "member" }).execute();
      expect(await User.on(adapter).count()).toBe(3);
      await q.delete.where("users.id", "=", 3).execute();
      expect(await User.on(adapter).count()).toBe(2);
      // each access mints a FRESH single-use builder
      expect(q.select).not.toBe(q.select);
    } finally {
      await resetTables();
    }
  });

  it("Model.query honors the per-model adapter override", async () => {
    User.adapter = adapter; // no global default configured
    try {
      const rows = await (User as any).query.select.selectAll().execute();
      expect(rows).toHaveLength(2);
    } finally {
      User.adapter = undefined;
    }
  });

  it("relation.query anchors the native builders with the WHERE pre-applied", async () => {
    Orm.configure({ adapter });
    try {
      // Untyped in this program — the typed surface is asserted in
      // tests/registry/fixture.
      const admins = await (User.admins() as any).query.select
        .selectAll()
        .execute();
      expect(admins.map((r: any) => r.email)).toEqual(["a@x.com"]);
      // chained wheres and scope args travel; further native chaining works
      const rows = await (PaymentMethod.byKind("card").where({ status: "ok" }) as any).query.select
        .select(["payment_methods.id"])
        .orderBy("payment_methods.id")
        .execute();
      expect(rows.map((r: any) => r.id)).toEqual([1]);
      // scoped update touches only the relation's rows
      const updated = await (PaymentMethod.byKind("bank") as any).query.update
        .set({ status: "expired" })
        .executeTakeFirst();
      expect(Number(updated.numUpdatedRows)).toBe(2);
      expect(await PaymentMethod.on(adapter).where({ status: "expired" }).count()).toBe(3);
      // scoped delete, and insert is absent from a scoped anchor
      await (Charge.where({ id: [1, 2] }) as any).query.delete.execute();
      expect(await Charge.on(adapter).count()).toBe(1);
      expect("insert" in (User.admins() as any).query).toBe(false);
      expect("insert" in (User as any).query).toBe(true);
    } finally {
      await resetTables();
    }
  });

  it("relation.query resolves the relation's own adapter (.on(tx) stays scoped)", async () => {
    Orm.configure({ adapter });
    await expect(
      Orm.transaction(async (tx) => {
        await (User.on(tx).admins() as any).query.update
          .set({ role: "member" })
          .execute();
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    // rolled back — the scoped statement ran on the tx connection
    expect((await User.on(adapter).find(1))!.role).toBe("admin");
  });

  it("association handles anchor native builders scoped to the owner", async () => {
    Orm.configure({ adapter });
    try {
      const user = (await User.on(adapter).find(1))!;
      // hasMany: the foreign-key routing travels
      const rows = await (user.paymentMethods as any).query.select
        .selectAll()
        .orderBy("payment_methods.id")
        .execute();
      expect(rows.map((r: any) => r.id)).toEqual([1, 2, 3]);
      // chained scope calls travel too
      const cards = await (user.paymentMethods as any).cards().query.select
        .selectAll()
        .orderBy("payment_methods.id")
        .execute();
      expect(cards.map((r: any) => r.id)).toEqual([1, 2]);
      // a native write scoped to the association + chain
      await (user.paymentMethods as any).cards().query.update
        .set({ status: "expired" })
        .execute();
      expect(
        await PaymentMethod.on(adapter).where({ status: "expired" }).count(),
      ).toBe(3); // pm 4 was already expired; user 1's cards (1, 2) joined it
      // belongsTo anchors on the target's table
      const pm = (await PaymentMethod.on(adapter).find(4))!;
      const owners = await (pm.user as any).query.select.selectAll().execute();
      expect(owners.map((o: any) => o.id)).toEqual([2]);
      // `as`-routed association: the polymorphic type filter travels
      const notes = await (user.notes as any).query.select
        .selectAll()
        .orderBy("notes.id")
        .execute();
      expect(notes.map((n: any) => n.id)).toEqual([1, 3]);
      // a loaded handle anchors identically — fresh DB builders, not the array
      const loaded = (await User.on(adapter)
        .includes({ paymentMethods: {} })
        .find(1))!;
      const again = await (loaded.paymentMethods as any).query.select
        .selectAll()
        .execute();
      expect(again).toHaveLength(3);
    } finally {
      await resetTables();
    }
  });

  it("handle .query rides the record's executor: tx-loaded records stay scoped", async () => {
    Orm.configure({ adapter });
    await expect(
      Orm.transaction(async (tx) => {
        const user = (await User.on(tx).find(1))!;
        await (user.paymentMethods as any).query.update
          .set({ status: "expired" })
          .execute();
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    // rolled back — the anchored statement ran on the tx connection
    expect(
      await PaymentMethod.on(adapter).where({ status: "expired" }).count(),
    ).toBe(2);
  });

  it("handle .query on an unresolved code-split target explains itself", async () => {
    class SplitUser extends Model.define("SplitUser", "users", {
      id: Model.Number,
      email: Model.String,
      role: Model.String,
    }).base() {
      methods = Model.hasMany(codeSplit(PaymentMethod), {
        foreignKey: "user_id",
      });
    }
    const user = (await SplitUser.on(adapter).find(1))!;
    expect(() => (user.methods as any).query).toThrow(/code-split target/);
    await user.methods; // resolves the dynamic import
    const rows = await (user.methods as any).query.select.selectAll().execute();
    expect(rows).toHaveLength(3);
  });

  it("tx.query(Model) stays inside the transaction", async () => {
    Orm.configure({ adapter });
    await expect(
      Orm.transaction(async (tx) => {
        await (tx as KyselyAdapter)
          .query(User)
          .update.set({ role: "member" })
          .where("users.id", "=", 1)
          .execute();
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    // rolled back — proof the native statement ran on the tx connection
    expect((await User.on(adapter).find(1))!.role).toBe("admin");
  });
});
