import { PGlite } from "@electric-sql/pglite";
import { Effect, Schema, SchemaGetter } from "effect";
import { Kysely, sql, type SqlBool } from "kysely";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { codeSplit } from "../helpers/codeSplit.js";
import { nullTable } from "../helpers/composite.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { capturingDialect, pgliteClient, pgliteDialect } from "../helpers/PGliteDialect.js";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Derivation from "../../src/model/Derivation.js";
import Derived from "../../src/query/Derived.js";
import type Query from "../../src/query/Query.js";
import {
  pglite as pglitePreset,
  translateDriverDates,
} from "../../src/plugins/translate-driver-dates.js";
import { forwardScopes } from "../../src/plugins/forward-scopes.js";
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { lowerScopes } from "../../src/plugins/lower-scopes.js";
import Adapter from "../../src/query/Adapter.js";
import Statements from "../helpers/statements.js";
import {
  Company,
  Folder,
  Remark,
  Sheet,
  Shelf,
  Template,
  Version,
  memoModels,
  memoSeed,
  memoTables,
  pickModels,
  pickSeed,
  pickTables,
} from "../helpers/picks.js";
import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import { Album, Photo, Post, Tagging } from "../helpers/traits.js";
import Condition from "../../src/model/Condition.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Json from "../../src/query/Json.js";
import Orm from "../../src/Orm.js";
import {
  Charge,
  Feature,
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
let client: PGlite;
let adapter: KyselyAdapter<any, "postgres">;
/** The same database through a driver that records emitted SQL. */
let capturing: KyselyAdapter<any, "postgres">;
const capturedSql: string[] = [];

const resetTables = async () => {
  await db.deleteFrom("notes").execute();
  await db.deleteFrom("charges").execute();
  await db.deleteFrom("payment_methods").execute();
  await db.deleteFrom("profiles").execute();
  await db.deleteFrom("organization_features").execute();
  await db.deleteFrom("features").execute();
  await db.deleteFrom("memberships").execute();
  await db.deleteFrom("organizations").execute();
  await db.deleteFrom("users").execute();
  for (const [table, rows] of Object.entries(seed()))
    for (const row of rows) await db.insertInto(table).values(row).execute();
};

beforeAll(async () => {
  client = pgliteClient();
  db = new Kysely({ dialect: pgliteDialect(client) });
  capturing = new KyselyAdapter(
    new Kysely({ dialect: capturingDialect(pgliteDialect(client), capturedSql) }),
    { dialect: "postgres" },
  );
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
  await sql`create table features (
    id integer primary key,
    name text not null,
    beta boolean not null
  )`.execute(db);
  await sql`create table organization_features (
    id integer primary key,
    organization_id integer not null references organizations(id),
    feature_id integer not null references features(id)
  )`.execute(db);
  await sql`create table deferred_children (
    id integer primary key,
    parent_id integer not null references users(id) deferrable initially deferred
  )`.execute(db);
  await sql`create table docs (
    id integer primary key,
    data jsonb not null,
    blob jsonb,
    label jsonb not null,
    settings jsonb
  )`.execute(db);
  // the trait fixtures (tests/helpers/traits.ts)
  await sql`create table albums (
    id integer primary key generated always as identity,
    public boolean not null
  )`.execute(db);
  await sql`create table photos (
    id integer primary key generated always as identity,
    album_id integer not null references albums(id),
    title text not null,
    deleted_at timestamptz,
    slug text not null
  )`.execute(db);
  await sql`create table posts (
    id integer primary key generated always as identity,
    headline text not null,
    deleted_at timestamptz,
    slug text not null
  )`.execute(db);
  await sql`create table taggings (
    id integer primary key generated always as identity,
    label text not null,
    taggable_type text not null,
    taggable_id integer not null
  )`.execute(db);
  adapter = new KyselyAdapter(db, { dialect: "postgres" });
  await resetTables();
}, 60000);

afterAll(async () => {
  await db?.destroy();
});

afterEach(() => {
  Orm.configure({ adapter: undefined });
});

describe("kysely + PGlite integration", () => {
  test("round-trips: raw inserts, ORM queries, decoded records", async () => {
    const user = await User.on(adapter).findBy({ email: "a@x.com" });
    expect(user).toBeDefined();
    expect(user!.id).toBe(1);
    expect(user!.role).toBe("admin");
    expect(typeof user!.id).toBe("number");
  });

  test("where, expression builder, order, limit against real SQL", async () => {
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
      .where((pm) => Model.or(pm.status.eq("expired"), pm.chargesCount.gte(10)))
      .all();
    expect(grouped.map((m) => m.id).sort()).toEqual([1, 2, 4]);
  });

  test("batches: keyset pages over id, includes on every batch", async () => {
    const seen: number[][] = [];
    for await (const batch of PaymentMethod.on(adapter).includes({ charges: {} }).batches({ size: 3 })) {
      seen.push(batch.map((method) => method.id));
      expect(batch.every((method) => Array.isArray(method.charges))).toBe(true);
    }
    expect(seen).toEqual([[1, 2, 3], [4]]);
    const cards = [];
    for await (const batch of PaymentMethod.on(adapter).where({ kind: "card" }).batches({ size: 1 }))
      cards.push(...batch.map((method) => method.id));
    expect(cards).toEqual((await PaymentMethod.on(adapter).where({ kind: "card" }).ids()).sort((a, b) => a - b));
  });

  test("batched includes: nested tree in level-batched queries", async () => {
    const users = await User.on(adapter)
      .includes({ paymentMethods: { charges: {} }, profile: {} })
      .order((u) => u.id)
      .all();
    expect(users).toHaveLength(2);
    const [a, b] = users;
    expect(a!.paymentMethods.map((m) => m.id).sort()).toEqual([1, 2, 3]);
    expect(
      a!.paymentMethods
        .find((m) => m.id === 1)!
        .charges.map((c) => c.amount)
        .sort((x, y) => x - y)
    ).toEqual([50, 100]);
    expect(a!.profile?.bio).toBe("hi");
    expect(b!.paymentMethods.map((m) => m.id)).toEqual([4]);
    expect(b!.profile).toBeUndefined();
  });

  test("scoped includes fetch the union in SQL and serve subsets", async () => {
    const user = await User.on(adapter)
      .includes({
        paymentMethods: Model.scoped(
          Model.or(
            PaymentMethod.scopes.cards,
            PaymentMethod.scopes.byKind("bank")
          ),
          { charges: {} }
        ),
      })
      .find(1);
    expect(
      user!.paymentMethods
        .cards()
        .map((m) => m.id)
        .sort()
    ).toEqual([1, 2]);
    expect(user!.paymentMethods.byKind("bank").map((m) => m.id)).toEqual([3]);
    const full = await user!.paymentMethods;
    expect(full).toHaveLength(3);
  });

  test("lazy loads route through the record's adapter", async () => {
    const charge = await Charge.on(adapter).find(1);
    const method = await charge!.paymentMethod;
    expect(method.kind).toBe("card");
    const owner = await method.user;
    expect(owner.email).toBe("a@x.com");
  });

  test("a belongsTo child shared by two parents is one record on real SQL", async () => {
    const charges = await Charge.on(adapter)
      .includes({ paymentMethod: {} })
      .order((c) => c.id)
      .all();
    expect(charges[0]!.paymentMethod).toBe(charges[1]!.paymentMethod);
    expect(charges[2]!.paymentMethod).not.toBe(charges[0]!.paymentMethod);
  });

  test("through associations round-trip lazily and preloaded on real SQL", async () => {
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

    // the reverse direction: the same hop, doors in the other walking order
    const acmeMembers = await Organization.on(adapter)
      .includes({ members: {} })
      .find(1);
    expect(acmeMembers!.members.map((u) => u.email).sort()).toEqual([
      "a@x.com",
      "b@x.com",
    ]);
  });

  test("multi-hop through paths run as one nested semi-join on real SQL", async () => {
    // lazy: one statement, one nested subquery per hop, distinct targets
    const user = await User.on(adapter).find(1);
    const features = await user!.features;
    expect(features.map((f) => f.name).sort()).toEqual(["audit", "sso"]);
    // scope chains still ride the target
    expect((await user!.features.stable()).map((f) => f.name)).toEqual(["sso"]);

    // preloaded: the synthesized node chain batches through the shared class
    const loaded = await User.on(adapter).includes({ features: {} }).find(1);
    expect(loaded!.features.map((f) => f.name).sort()).toEqual([
      "audit",
      "sso",
    ]);

    // existence filter: nested subqueries compile inline
    const withApi = await User.on(adapter)
      .where((u) => u.features.some((f) => f.name.eq("api")))
      .all();
    expect(withApi).toEqual([]);
  });

  test("existence filters compile to semi-join subqueries on real SQL", async () => {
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
        .count()
    ).toBe(2);

    // composes into hand-written queries: the subquery travels through
    // relation.filter like any condition (`as any` because this program
    // deliberately registers no adapter type — the registry fixture owns
    // the typed assertions)
    Orm.configure({ adapter });
    const filtered = User.where((u) =>
      u.paymentMethods.some((pm) => pm.chargesCount.gt(9))
    ) as any;
    const rows = await adapter.db
      .selectFrom("users")
      .selectAll()
      .where(filtered.filter)
      .execute();
    expect(rows.map((r: any) => r.id)).toEqual([1]);
  });

  test("correlated existence filters run as SQL EXISTS", async () => {
    // child column vs parent column: no uncorrelated rewrite exists
    const methods = await PaymentMethod.on(adapter)
      .where((pm) => pm.charges.some((c) => c.amount.gt(pm.chargesCount)))
      .all();
    expect(methods.map((m) => m.id)).toEqual([1, 3]);
    // none(): NOT EXISTS, NULL-safe by construction
    const rest = await PaymentMethod.on(adapter)
      .where((pm) => pm.charges.none((c) => c.amount.gt(pm.chargesCount)))
      .all();
    expect(rest.map((m) => m.id)).toEqual([2, 4]);
    // nested correlation to the middle scope inside a lowerable outer form
    const users = await User.on(adapter)
      .where((u) =>
        u.paymentMethods.some((pm) =>
          pm.charges.some((c) => c.amount.gt(pm.chargesCount))
        )
      )
      .all();
    expect(users.map((u) => u.id)).toEqual([1]);

    // filterAs rewrites outer references to the alias the query binds
    Orm.configure({ adapter });
    const correlated = PaymentMethod.where((pm) =>
      pm.charges.some((c) => c.amount.gt(pm.chargesCount))
    ) as any;
    const aliased = await adapter.db
      .selectFrom("payment_methods as pm")
      .selectAll()
      .where(correlated.filterAs("pm"))
      .execute();
    expect(aliased.map((r: any) => r.id).sort()).toEqual([1, 3]);
  });

  test("count / updateAll / deleteAll", async () => {
    expect(await PaymentMethod.on(adapter).count()).toBe(4);
    expect(
      await PaymentMethod.on(adapter).where({ kind: "bank" }).updateAll({
        status: "ok",
      })
    ).toBe(2);
    expect(
      await PaymentMethod.on(adapter).where({ status: "ok" }).count()
    ).toBe(3);
    expect(
      await Charge.on(adapter)
        .where((c) => c.amount.lt(60))
        .deleteAll()
    ).toBe(2);
    expect(await Charge.on(adapter).count()).toBe(1);
    await resetTables();
  });

  test("transactions: commit persists, rollback reverts, routing works", async () => {
    Orm.configure({ adapter });
    await Orm.transaction(async (tx) => {
      await PaymentMethod.on(tx)
        .where({ id: 1 })
        .updateAll({ status: "expired" });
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
      })
    ).rejects.toThrow("boom");
    const rolledBack = await PaymentMethod.on(adapter).find(1);
    expect(rolledBack!.status).toBe("expired");
    await resetTables();
  });

  test("a tx-loaded record refuses lazy loads after completion", async () => {
    Orm.configure({ adapter });
    const leaked = await Orm.transaction(async (tx) => User.on(tx).find(1));
    await expect(async () => {
      await leaked!.paymentMethods;
    }).rejects.toThrow(/transaction has completed/);
  });

  test("count honors limit/offset via a bounded subquery", async () => {
    expect(await PaymentMethod.on(adapter).limit(2).count()).toBe(2);
    expect(await PaymentMethod.on(adapter).offset(3).count()).toBe(1);
    expect(await PaymentMethod.on(adapter).count()).toBe(4);
  });

  test("driver errors classify into SqlError reasons, catchable by reason", async () => {
    Orm.configure({ adapter });
    // a primary key collision is a unique violation (an explicit id on
    // create is allowed, for seeding; the id is never written by update)
    await expect(User.create({ id: 1, email: "dup@x.com", role: "member" })).rejects.toMatchObject({
      _tag: "SqlError",
      reason: { _tag: "UniqueViolation" },
    });
    // deleting a referenced row is a constraint error
    await expect(User.where({ id: 1 }).deleteAll()).rejects.toMatchObject({
      _tag: "SqlError",
      reason: { _tag: "ConstraintError" },
    });
    const caught = await Effect.runPromise(
      User.create({ id: 1, email: "dup@x.com", role: "member" })
        .pipe(
          Effect.catchReason("SqlError", "UniqueViolation", (reason) =>
            Effect.succeed(reason.constraint),
          ),
          Effect.provide(Orm.layer(adapter)),
        ),
    );
    expect(caught).toContain("users");
  });

  test("a failing commit is classified and releases the connection", async () => {
    Orm.configure({ adapter });
    // a deferred constraint violation surfaces at COMMIT, not at the insert
    await expect(
      Orm.transaction(async (tx) => {
        await sql`insert into deferred_children (id, parent_id) values (1, 999)`.execute(tx.db);
      }),
    ).rejects.toMatchObject({ _tag: "SqlError", reason: { _tag: "ConstraintError" } });
    // the connection came back (PGlite has exactly one): the next statement runs
    expect(await User.count()).toBe(seed().users!.length);
    expect(
      (await sql`select count(*)::int as n from deferred_children`.execute(db)).rows[0],
    ).toEqual({ n: 0 });
  });

  test("nested transactions join the current one instead of crashing", async () => {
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
        expect(
          await inner.count({
            type: "select",
            model: "User",
            table: "users",
            conditions: [],
            order: [],
            includes: [],
          })
        ).toBe(2);
      });
    });
  });

  test("SQL and the in-memory matcher agree on NOT over NULL columns", async () => {
    class TagUser extends Model.define("TagUser", "tag_users", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            notes = Association.hasMany(TagNote, { inverse: (n) => n.user });
          },
      )
      .base() {}
    class TagNote extends Model.define("TagNote", "tag_notes", {
      id: Column.Int32,
      userId: Column.Int32,
      tag: Column.Nullable(Column.String),
    })
      .associations(
        (Base) =>
          class extends Base {
            user = Association.belongsTo(TagUser);
          },
      )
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
    const loadedUser = await TagUser.on(adapter)
      .includes({ notes: {} })
      .find(1);
    const viaMatcher = loadedUser!.notes.notX();
    expect(viaMatcher.map((n) => n.id)).toEqual([2]);
    // and `{ tag: null }` criteria (normalized to `isNull` at build time)
    // agree both ways too
    expect((await lazyUser!.notes.untagged()).map((n) => n.id)).toEqual([3]);
    expect(loadedUser!.notes.untagged().map((n) => n.id)).toEqual([3]);
  });

  test("traits on real SQL: a trait association loads and writes, a trait scope and generator run, a trait method updates", async () => {
    const album = await Album.on(adapter).create({ public: true });
    const photo = await Photo.on(adapter).create({ albumId: album.id, title: "Sunset Over Water" });
    expect(photo.slug).toBe("sunset-over-water");
    const post = await Post.on(adapter).create({ headline: "A Rather Long Headline That Keeps Going On And On" });
    expect(post.slug).toHaveLength(40);
    // the trait association, written through the host and loaded through it
    await Tagging.on(adapter).create({ label: "sky", taggableType: "Photo", taggableId: photo.id });
    await Tagging.on(adapter).create({ label: "sky", taggableType: "Post", taggableId: post.id });
    const loaded = (await Photo.on(adapter).includes({ taggings: {}, album: {} }).find(photo.id))!;
    expect(loaded.taggings.map((t) => t.label)).toEqual(["sky"]);
    expect(loaded.album.public).toBe(true);
    expect((await loaded.taggings[0]!.taggable).constructor).toBe(Photo);
    // trait scopes chained with the host's on real SQL
    expect((await Photo.on(adapter).fresh().all()).map((p) => p.id)).toEqual([photo.id]);
    expect((await Photo.on(adapter).deleted().all())).toEqual([]);
    // a trait method updating through the record, and a trait static over the host
    const gone = await loaded.update({ deletedAt: Temporal.Now.instant() });
    expect(gone.isDeleted()).toBe(true);
    expect((await Photo.on(adapter).active().all())).toEqual([]);
    const back = await gone.restore();
    expect(back.isDeleted()).toBe(false);
    expect((await Photo.on(adapter).active().all()).map((p) => p.id)).toEqual([photo.id]);
    Orm.configure({ adapter });
    expect((await Photo.tagged("sky").all()).length).toBe(1);
    await db.deleteFrom("taggings").execute();
    await db.deleteFrom("photos").execute();
    await db.deleteFrom("posts").execute();
    await db.deleteFrom("albums").execute();
  });

  test("polymorphic belongsTo round-trips lazily and preloaded", async () => {
    const notes = await Note.on(adapter)
      .includes({ subject: {} })
      .find(1, 2, 5);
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

  test("single-column polymorphic layouts round-trip on real SQL", async () => {
    class PolyOwner extends Model.define("PolyOwner", "poly_owners", {
      id: Column.Int32,
      name: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            stickers = Association.hasMany(PolySticker, { inverse: (s) => s.subject });
            badges = Association.hasMany(PolyBadge, { inverse: (b) => b.subject });
          },
      )
      .base() {}
    class PolySticker extends Model.define("PolySticker", "poly_stickers", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [PolyOwner])),
      label: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([PolyOwner]);
          },
      )
      .base() {}
    class PolyBadge extends Model.define("PolyBadge", "poly_badges", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.json(() => [PolyOwner])),
      label: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([PolyOwner]);
          },
      )
      .base() {}
    await sql`create table poly_owners (id integer primary key, name text not null)`.execute(
      db
    );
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
      {
        id: 1,
        subject_ref: JSON.stringify({ id: 1, type: "PolyOwner" }),
        label: "gold",
      },
      {
        id: 2,
        subject_ref: JSON.stringify({ type: "PolyOwner", id: 2 }),
        label: "silver",
      },
    ])
      await db.insertInto("poly_badges").values(row).execute();

    // delimited: poly side, both directions
    const sticker = (await PolySticker.on(adapter)
      .includes({ subject: {} })
      .find(1))!;
    expect(Model.is(sticker.subject, PolyOwner)).toBe(true);
    expect(sticker.subject!.id).toBe(1); // text ref id restored to number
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
    const badge = (await PolyBadge.on(adapter)
      .includes({ subject: {} })
      .find(2))!;
    expect(Model.is(badge.subject, PolyOwner)).toBe(true);
    expect(badge.subject!.name).toBe("b");
    // The has side matches a ref stored in another key order: the lookup
    // binds canonical text and jsonb compares by value; preload serving
    // parses both sides by the implicit column's json kind.
    const ownerTwo = (await PolyOwner.on(adapter).includes({ badges: {} }).find(2))!;
    expect(ownerTwo.badges.map((b) => b.label)).toEqual(["silver"]);
    // A polymorphic member under a has-side branch: the subject lookup runs
    // inside the re-entered stickers statement, one level down.
    const nested = (await PolyOwner.on(adapter).includes({ stickers: { subject: {} } }).find(1))!;
    expect(nested.stickers.map((s) => s.label)).toEqual(["s1"]);
    expect(nested.stickers.every((s) => Model.is(s.subject, PolyOwner) && s.subject.id === 1)).toBe(true);
  });

  test("a bigint id under the json layout is stored as a JSON string and restored on real SQL", async () => {
    class BigOwner extends Model.define("BigOwner", "big_owners", {
      id: Column.Int64.bigint,
      name: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            badges = Association.hasMany(BigBadge, { inverse: (b) => b.subject });
          },
      )
      .base() {}
    class BigBadge extends Model.define("BigBadge", "big_badges", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.json(() => [BigOwner])),
      label: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([BigOwner]);
          },
      )
      .base() {}
    const big = "9007199254740993"; // 2^53 + 1: a JSON number would round it
    await sql`create table big_owners (id bigint primary key, name text not null)`.execute(db);
    await sql`create table big_badges (
      id integer primary key,
      subject_ref jsonb,
      label text not null
    )`.execute(db);
    await sql`insert into big_owners (id, name) values (${sql.raw(big)}, 'L')`.execute(db);
    await sql`insert into big_badges (id, subject_ref, label) values (1, ${`{"id":"${big}","type":"BigOwner"}`}, 'gold')`.execute(
      db,
    );
    const badge = (await BigBadge.on(adapter).find(1))!;
    const subject = await badge.subject;
    expect(Model.is(subject, BigOwner) && subject.id === BigInt(big)).toBe(true);
    const owner = (await BigOwner.on(adapter).find(BigInt(big)))!;
    expect((await owner.badges).map((b) => b.label)).toEqual(["gold"]);
    const served = (await BigBadge.on(adapter).includes({ subject: {} }).find(1))!;
    expect(Model.is(served.subject, BigOwner) && served.subject.name).toBe("L");
    const withBadges = (await BigOwner.on(adapter).includes({ badges: {} }).find(BigInt(big)))!;
    expect(withBadges.badges.map((b) => b.id)).toEqual([1]);
  });

  test("`as`-declared associations filter by the type column in SQL", async () => {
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

  test("a relation composes into a hand-written kysely query", async () => {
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

  test("composed filters qualify columns, so joins stay unambiguous", async () => {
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

  test("an unfiltered relation composes to TRUE", async () => {
    const rows = await db
      .selectFrom("users")
      .where(adapter.filter(User.relation()))
      .selectAll()
      .execute();
    expect(rows).toHaveLength(2);
  });

  test("relation.filter composes without naming the adapter", async () => {
    Orm.configure({ adapter });
    // Untyped in this program — the typed surface is asserted in
    // tests/registry/fixture.
    const admins = await db
      .selectFrom("users")
      .where(User.admins().filter)
      .selectAll()
      .execute();
    expect(admins.map((r: any) => r.email)).toEqual(["a@x.com"]);
    // an unfiltered relation still compiles to TRUE
    const everyone = await db
      .selectFrom("users")
      .where(User.relation().filter)
      .selectAll()
      .execute();
    expect(everyone).toHaveLength(2);
  });

  test("filterAs qualifies by the alias: one predicate per occurrence", async () => {
    Orm.configure({ adapter });
    const rows = await db
      .selectFrom("users as u")
      .where(User.admins().filterAs("u"))
      .selectAll()
      .execute();
    expect(rows.map((r: any) => r.email)).toEqual(["a@x.com"]);
    // self-join: the same table bound twice, each alias with its own filter
    const combos = await db
      .selectFrom("payment_methods as card")
      .innerJoin("payment_methods as bank", "bank.user_id", "card.user_id")
      .where(PaymentMethod.byKind("card").filterAs("card"))
      .where(PaymentMethod.byKind("bank").filterAs("bank"))
      .select(["card.id as card_id", "bank.id as bank_id"])
      .orderBy("card_id")
      .execute();
    expect(combos.map((r: any) => [r.card_id, r.bank_id])).toEqual([
      [1, 3],
      [2, 3],
    ]);
  });

  test("Model.cols / Model.alias evaluate to qualified snake refs and run", async () => {
    expect(User.cols.email).toBe("users.email");
    expect(PaymentMethod.cols.chargesCount).toBe(
      "payment_methods.charges_count"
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
      .where(User.admins().filter)
      .orderBy(PaymentMethod.cols.chargesCount, "desc")
      .select(PaymentMethod.cols.id)
      .execute();
    expect(rows.map((r: any) => r.id)).toEqual([1, 3, 2]);
  });

  test("the transaction guard passes the adapter's own surface through", async () => {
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

  test("Model.query surfaces the adapter's native builders", async () => {
    Orm.configure({ adapter });
    try {
      // Untyped in this program — the Registry is augmented per-app; the
      // typed surface is asserted in tests/registry/fixture.
      const q = User.query;
      const admins = await q.select
        .selectAll()
        .where("users.role", "=", "admin")
        .execute();
      expect(admins.map((r: any) => r.email)).toEqual(["a@x.com"]);
      await q.update.set({ role: "admin" }).where("users.id", "=", 2).execute();
      expect((await User.on(adapter).find(2))!.role).toBe("admin");
      await q.insert
        .values({ id: 3, email: "c@x.com", role: "member" })
        .execute();
      expect(await User.on(adapter).count()).toBe(3);
      await q.delete.where("users.id", "=", 3).execute();
      expect(await User.on(adapter).count()).toBe(2);
      // each access mints a FRESH single-use builder
      expect(q.select).not.toBe(q.select);
    } finally {
      await resetTables();
    }
  });

  test("relation.query anchors the native builders with the WHERE pre-applied", async () => {
    Orm.configure({ adapter });
    try {
      // Untyped in this program — the typed surface is asserted in
      // tests/registry/fixture.
      const admins = await User.admins().query.select.selectAll().execute();
      expect(admins.map((r: any) => r.email)).toEqual(["a@x.com"]);
      // chained wheres and scope args travel; further native chaining works
      const rows = await PaymentMethod.byKind("card")
        .where({ status: "ok" })
        .query.select.select(["payment_methods.id"])
        .orderBy("payment_methods.id")
        .execute();
      expect(rows.map((r: any) => r.id)).toEqual([1]);
      // scoped update touches only the relation's rows
      const updated = await PaymentMethod.byKind("bank")
        .query.update.set({ status: "expired" })
        .executeTakeFirst();
      expect(Number(updated.numUpdatedRows)).toBe(2);
      expect(
        await PaymentMethod.on(adapter).where({ status: "expired" }).count()
      ).toBe(3);
      // scoped delete, and insert is absent from a scoped anchor
      await Charge.where({ id: [1, 2] }).query.delete.execute();
      expect(await Charge.on(adapter).count()).toBe(1);
      expect("insert" in User.admins().query).toBe(false);
      expect("insert" in User.query).toBe(true);
    } finally {
      await resetTables();
    }
  });

  test("relation.query resolves the relation's own adapter (.on(tx) stays scoped)", async () => {
    Orm.configure({ adapter });
    await expect(
      Orm.transaction(async (tx) => {
        await User.on(tx)
          .admins()
          .query.update.set({ role: "member" })
          .execute();
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    // rolled back — the scoped statement ran on the tx connection
    expect((await User.on(adapter).find(1))!.role).toBe("admin");
  });

  test("association handles anchor native builders scoped to the owner", async () => {
    Orm.configure({ adapter });
    try {
      const user = (await User.on(adapter).find(1))!;
      // hasMany: the foreign-key routing travels
      const rows = await user.paymentMethods.query.select
        .selectAll()
        .orderBy("payment_methods.id")
        .execute();
      expect(rows.map((r: any) => r.id)).toEqual([1, 2, 3]);
      // chained scope calls travel too
      const cards = await user.paymentMethods
        .cards()
        .query.select.selectAll()
        .orderBy("payment_methods.id")
        .execute();
      expect(cards.map((r: any) => r.id)).toEqual([1, 2]);
      // a native write scoped to the association + chain
      await user.paymentMethods
        .cards()
        .query.update.set({ status: "expired" })
        .execute();
      expect(
        await PaymentMethod.on(adapter).where({ status: "expired" }).count()
      ).toBe(3); // pm 4 was already expired; user 1's cards (1, 2) joined it
      // belongsTo anchors on the target's table
      const pm = (await PaymentMethod.on(adapter).find(4))!;
      const owners = await pm.user.query.select.selectAll().execute();
      expect(owners.map((o: any) => o.id)).toEqual([2]);
      // `as`-routed association: the polymorphic type filter travels
      const notes = await user.notes.query.select
        .selectAll()
        .orderBy("notes.id")
        .execute();
      expect(notes.map((n: any) => n.id)).toEqual([1, 3]);
      // a loaded handle anchors identically — fresh DB builders, not the array
      const loaded = (await User.on(adapter)
        .includes({ paymentMethods: {} })
        .find(1))!;
      const again = await loaded.paymentMethods.query.select
        .selectAll()
        .execute();
      expect(again).toHaveLength(3);
    } finally {
      await resetTables();
    }
  });

  test("through handles anchor with the semi-join pre-applied on real SQL", async () => {
    Orm.configure({ adapter });
    try {
      const user = (await User.on(adapter).find(1))!;
      // the anchor is on the TARGET table; the join hop rides as `id IN
      // (SELECT organization_id FROM memberships WHERE user_id = 1)` —
      // distinct despite user 1's duplicate membership to organization 1
      const rows = await user.organizations.query.select
        .selectAll()
        .orderBy("organizations.id")
        .execute();
      expect(rows.map((r: any) => r.name)).toEqual(["Acme", "Globex"]);
      // chained scopes travel after the routing
      const pro = await user.organizations
        .pro()
        .query.select.select(["organizations.id"])
        .execute();
      expect(pro.map((r: any) => r.id)).toEqual([1]);
      // a native write scoped through the join: only user 1's organizations
      const updated = await user.organizations.query.update
        .set({ plan: "pro" })
        .executeTakeFirst();
      expect(Number(updated.numUpdatedRows)).toBe(2);
      expect(await Organization.on(adapter).pro().count()).toBe(3);
      // the singular form anchors the same row filter
      const viaOne = await user
        .primaryOrganization!.query.select.selectAll()
        .orderBy("organizations.id")
        .execute();
      expect(viaOne.map((r: any) => r.id)).toEqual([1, 2]);
    } finally {
      await resetTables();
    }
  });

  test("handle .query rides the record's executor: tx-loaded records stay scoped", async () => {
    Orm.configure({ adapter });
    await expect(
      Orm.transaction(async (tx) => {
        const user = (await User.on(tx).find(1))!;
        await user.paymentMethods.query.update
          .set({ status: "expired" })
          .execute();
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    // rolled back — the anchored statement ran on the tx connection
    expect(
      await PaymentMethod.on(adapter).where({ status: "expired" }).count()
    ).toBe(2);
  });

  test("handle .query on an unresolved code-split target explains itself", async () => {
    class SplitUser extends Model.define("SplitUser", "users", {
      id: Column.Int32,
      email: Column.String,
      role: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            methods = Association.hasMany(codeSplit(SplitPM), { inverse: (pm) => pm.user });
          },
      )
      .base() {}
    class SplitPM extends Model.define("SplitPM", "payment_methods", {
      id: Column.Int32,
      userId: Column.Int32,
      kind: Column.Literal("card", "bank"),
      status: Column.Literal("ok", "expired"),
      chargesCount: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            user = Association.belongsTo(SplitUser);
          },
      )
      .base() {}
    const user = (await SplitUser.on(adapter).find(1))!;
    expect(() => user.methods.query).toThrow(/code-split target/);
    await user.methods; // resolves the dynamic import
    const rows = await user.methods.query.select.selectAll().execute();
    expect(rows).toHaveLength(3);
  });

  test("tx.query(Model) stays inside the transaction", async () => {
    Orm.configure({ adapter });
    await expect(
      Orm.transaction(async (tx) => {
        await (tx as KyselyAdapter)
          .query(User)
          .update.set({ role: "member" })
          .where("users.id", "=", 1)
          .execute();
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    // rolled back — proof the native statement ran on the tx connection
    expect((await User.on(adapter).find(1))!.role).toBe("admin");
  });
});

// A matches-less custom condition: opaque to the matcher (statically and at
// the runtime probe), yet fully compilable once its binding is mounted. Its
// scope lives on FtsPaymentMethod below; the binding sits with the other
// custom-condition fixtures further down.
const vip = Condition.custom("test.vip")<Record<string, never>>();

// A private model pair over the shared tables, so SCOPES can carry forwarded
// native predicates without teaching the shared models (which the isolated
// registry programs — no kysely registration — must keep typechecking) about
// them. The predicates are typed against the REGISTERED reference adapter
// (KyselyAdapter<TestDatabase>): eb is an expression builder over
// payment_methods, and `sql` is the adapter's raw-SQL surface.
class FtsPaymentMethod extends Model.define(
  "FtsPaymentMethod",
  "payment_methods",
  {
    id: Column.Int32,
    userId: Column.Int32,
    kind: Column.Literal("card", "bank"),
    status: Column.Literal("ok", "expired"),
    chargesCount: Column.Int32,
  }
)
  .associations(
    (Base) =>
      class extends Base {
        user = Association.belongsTo(NativeOwner);
      },
  )
  .scope({
    heavy: (q) =>
      q.where(
        Condition.native("payment_methods", (eb) => eb("charges_count", ">", 5))
      ),
    // raw SQL through the adapter's own tag; interpolations bind as params
    atLeast: (q) => (floor: number) =>
      q.where(
        Condition.native(
          "payment_methods",
          (_eb, sql) => sql<SqlBool>`charges_count >= ${floor}`
        )
      ),
    cards: (q) => q.where({ kind: "card" }),
    // a matches-less CUSTOM condition: opaque like a native, but compilable
    // through a mounted binding — the serving-matrix test below
    vip: (q) => q.where(vip({})),
  })
  .base() {}

class NativeOwner extends Model.define("NativeOwner", "users", {
  id: Column.Int32,
  email: Column.String,
  role: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        paymentMethods = Association.hasMany(FtsPaymentMethod, { inverse: (f) => f.user });
      },
  )
  .base() {}

describe("NULL placement on real SQL", () => {
  afterEach(async () => {
    await resetTables();
  });

  // The seeded notes: subject_id 1, 1, 1, 2 and one NULL (id 5). Postgres
  // sorts NULLs last ascending and first descending; the `nulls` flag
  // overrides; FakeAdapter mirrors both under its default dialect.
  test("the dialect default and the nulls flag agree with FakeAdapter", async () => {
    const ids = async (relation: { all(): PromiseLike<readonly { id: number }[]> }) =>
      (await relation.all()).map((n) => n.id);
    const bySubject = (adapter: Adapter, direction: "asc" | "desc" = "asc") =>
      Note.on(adapter).order((n) => n.subjectId, direction).order((n) => n.id);
    expect(await ids(bySubject(adapter))).toEqual([1, 2, 3, 4, 5]);
    expect(await ids(bySubject(adapter, "desc"))).toEqual([5, 4, 1, 2, 3]);
    expect(
      await ids(
        Note.on(adapter)
          .order((n) => n.subjectId, "asc", { nulls: "first" })
          .order((n) => n.id),
      ),
    ).toEqual([5, 1, 2, 3, 4]);
    const fake = new FakeAdapter(seed());
    expect(await ids(bySubject(fake))).toEqual([1, 2, 3, 4, 5]);
    expect(await ids(bySubject(fake, "desc"))).toEqual([5, 4, 1, 2, 3]);
    expect(
      await ids(
        Note.on(fake)
          .order((n) => n.subjectId, "asc", { nulls: "first" })
          .order((n) => n.id),
      ),
    ).toEqual([5, 1, 2, 3, 4]);
  });
});

describe("NULL placement on a MySQL-declared adapter", () => {
  // MySQL has no NULLS FIRST/LAST syntax; the adapter emulates the flag
  // with an `IS NULL` sort key ahead of the entry. The emulation is plain
  // SQL, so PGlite executes it, and the captured statement pins that no
  // NULLS keyword was emitted.
  test("the nulls flag becomes an IS NULL key, never the NULLS keyword", async () => {
    const captured: unknown[] = [];
    const spied = db.withPlugin({
      transformQuery: (args) => {
        captured.push(args.node);
        return args.node;
      },
      transformResult: async (args) => args.result,
    });
    const mysql = new KyselyAdapter(spied, { dialect: "mysql" });
    const ids = async (relation: { all(): PromiseLike<readonly { id: number }[]> }) =>
      (await relation.all()).map((n) => n.id);
    expect(
      await ids(
        Note.on(mysql)
          .order((n) => n.subjectId, "asc", { nulls: "first" })
          .order((n) => n.id),
      ),
    ).toEqual([5, 1, 2, 3, 4]);
    expect(JSON.stringify(captured.at(-1))).not.toMatch(/nulls/i);
    expect(
      await ids(
        Note.on(mysql)
          .order((n) => n.subjectId, "desc", { nulls: "last" })
          .order((n) => n.id),
      ),
    ).toEqual([4, 1, 2, 3, 5]);
  });
});

describe("forwarded native predicates on real SQL", () => {
  test("a native scope filters in the database, eb and sql-tag forms alike", async () => {
    const heavy = await FtsPaymentMethod.on(adapter)
      .heavy()
      .order((pm) => pm.id)
      .all();
    expect(heavy.map((pm) => pm.id)).toEqual([1, 4]);
    const atLeast = await FtsPaymentMethod.on(adapter)
      .atLeast(7)
      .order((pm) => pm.id)
      .all();
    expect(atLeast.map((pm) => pm.id)).toEqual([1, 4]);
  });

  test("composes with portable predicates through Model.or", async () => {
    const rows = await FtsPaymentMethod.on(adapter)
      .where((pm) =>
        Model.or(
          pm.kind.eq("bank"),
          Condition.native(
            "payment_methods",
            (_eb, sql) => sql<SqlBool>`charges_count >= ${10}`
          )
        )
      )
      .order((pm) => pm.id)
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1, 3, 4]);
  });

  test("rides relation.filter into a hand-written query, and the .query anchor", async () => {
    const composed = await db
      .selectFrom("payment_methods")
      .where(adapter.filter(FtsPaymentMethod.heavy()))
      .select("id")
      .orderBy("id")
      .execute();
    expect(composed.map((r: any) => r.id)).toEqual([1, 4]);
    const anchored = await FtsPaymentMethod.on(adapter)
      .heavy()
      .query.select.select("id")
      .orderBy("id")
      .execute();
    expect(anchored.map((r) => r.id)).toEqual([1, 4]);
  });

  test("serves a native-scoped preload exactly, and degrades derived access to a lazy query", async () => {
    const owner = (await NativeOwner.on(adapter)
      .includes({ paymentMethods: FtsPaymentMethod.scopes.heavy })
      .findBy({ id: 1 }))!;
    // Exact-match access serves by scope IDENTITY — no matcher involved, so
    // the in-memory-unevaluable native predicate costs nothing here.
    const exact = owner.paymentMethods.heavy();
    expect(Array.isArray(exact)).toBe(true);
    expect(exact.map((pm) => pm.id)).toEqual([1]);
    // A derived subset would need the matcher to filter the stored rows;
    // the native condition is unsupported there, so the access DEGRADES to
    // a lazy database query (never a crash, never an approximation).
    const derived = owner.paymentMethods.heavy().cards();
    expect(Array.isArray(derived)).toBe(false);
    expect((await derived).map((pm) => pm.id)).toEqual([1]);
  });

  test("degrades native scope calls on a full-set preload the same way", async () => {
    const owner = (await NativeOwner.on(adapter)
      .includes({ paymentMethods: {} })
      .findBy({ id: 1 }))!;
    expect(Array.isArray(owner.paymentMethods)).toBe(true); // full set, bare
    const derived = owner.paymentMethods.heavy();
    expect(Array.isArray(derived)).toBe(false); // → lazy re-query
    expect((await derived).map((pm) => pm.id)).toEqual([1]);
  });
});

// A custom condition's dialect-independent half (declared once, adapter-free)
// and its kysely binding (the dialect-bound compiler). The declaration would
// live in a distributable package; the binding in that package's kysely
// subpath, exported as a PLUGIN carrying it — bindings mount through the one
// extension entry, `plugins`.
const chargesAtLeast = Condition.custom("test.chargesAtLeast")<{
  floor: number;
}>({
  matches: (row, { floor }) => Number(row.charges_count) >= floor,
});

const chargesAtLeastKysely = KyselyAdapter.Condition.custom(
  chargesAtLeast,
  ({ floor }) => (_eb, sqlTag) => sqlTag<SqlBool>`charges_count >= ${floor}`
);

const vipKysely = KyselyAdapter.Condition.custom(
  vip,
  () => (_eb, sqlTag) => sqlTag<SqlBool>`charges_count > 5`
);

const chargesConditions = {
  name: "test.charges-conditions",
  conditions: [chargesAtLeastKysely],
};
const vipConditions = { name: "test.vip-conditions", conditions: [vipKysely] };

describe("custom conditions on real SQL", () => {
  test("a mounted binding compiles and filters in the database", async () => {
    const mounted = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [chargesConditions],
    });
    const rows = await PaymentMethod.on(mounted)
      .where(chargesAtLeast({ floor: 7 }))
      .order((pm) => pm.id)
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1, 4]);
  });

  test("composes with portable predicates through Model.or", async () => {
    const mounted = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [chargesConditions],
    });
    const rows = await PaymentMethod.on(mounted)
      .where((pm) => Model.or(pm.kind.eq("bank"), chargesAtLeast({ floor: 10 })))
      .order((pm) => pm.id)
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1, 3, 4]);
  });

  test("an unmounted custom condition is refused loudly", async () => {
    await expect(
      PaymentMethod.on(adapter).where(chargesAtLeast({ floor: 7 })).all()
    ).rejects.toThrow(
      /no binding mounted for the custom condition "test\.chargesAtLeast"/
    );
  });

  test("mounts ride into transactions", async () => {
    const mounted = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [chargesConditions],
    });
    await mounted.transaction(async (tx) => {
      const rows = await PaymentMethod.on(tx)
        .where(chargesAtLeast({ floor: 7 }))
        .order((pm) => pm.id)
        .all();
      expect(rows.map((pm) => pm.id)).toEqual([1, 4]);
    });
  });

  test("a matches-less custom is opaque yet compilable: exact serves, derived degrades", async () => {
    const mounted = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [vipConditions],
    });
    const owner = (await NativeOwner.on(mounted)
      .includes({ paymentMethods: FtsPaymentMethod.scopes.vip })
      .findBy({ id: 1 }))!;
    // Exact-identity access serves by scope identity — no matcher involved,
    // so the missing `matches` costs nothing here.
    const exact = owner.paymentMethods.vip();
    expect(Array.isArray(exact)).toBe(true);
    expect(exact.map((pm) => pm.id)).toEqual([1]);
    // A derived subset would need the matcher to filter the stored rows;
    // without `matches` the access DEGRADES to a lazy query, which the
    // mounted binding compiles back into SQL.
    const derived = owner.paymentMethods.vip().cards();
    expect(Array.isArray(derived)).toBe(false);
    expect((await derived).map((pm) => pm.id)).toEqual([1]);
  });

  test("refuses two different definitions under one wire name at mount", () => {
    const impostor = Condition.custom("test.chargesAtLeast")<{ floor: number }>();
    const impostorBinding = KyselyAdapter.Condition.custom(
      impostor,
      ({ floor }) => (_eb, sqlTag) => sqlTag<SqlBool>`charges_count < ${floor}`
    );
    // Across plugins too — the refusal names both mounts.
    expect(
      () =>
        new KyselyAdapter(db, {
      dialect: "postgres",
          plugins: [
            chargesConditions,
            { name: "test.impostor", conditions: [impostorBinding] },
          ],
        })
    ).toThrow(
      /two different custom conditions.*"test\.chargesAtLeast".*"test\.charges-conditions" and "test\.impostor"/s
    );
    // The same binding twice is a no-op, not a collision — across plugins too.
    const deduped = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [
        chargesConditions,
        { name: "test.again", conditions: [chargesAtLeastKysely] },
      ],
    });
    expect(deduped).toBeInstanceOf(KyselyAdapter);
  });

  test("one entry, both facets: middleware observes while bindings compile", async () => {
    // KyselyAdapter itself gained plugin mounting with the construction
    // option — statement middleware and condition bindings ride the SAME
    // stack, and the middleware sees the real statements.
    const log: string[] = [];
    const observed = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [
        {
          name: "test.trace",
          execute: (request, next) => {
            log.push(
              `${request.kind}:${(request.query as { table: string }).table}`
            );
            return next(request);
          },
        },
        chargesConditions,
      ],
    });
    const rows = await PaymentMethod.on(observed)
      .where(chargesAtLeast({ floor: 7 }))
      .order((pm) => pm.id)
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1, 4]);
    expect(log).toEqual(["select:payment_methods"]);
  });

  test("refuses an impostor definition meeting the mount at compile", async () => {
    const impostor = Condition.custom("test.chargesAtLeast")<{ floor: number }>();
    const mounted = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [chargesConditions],
    });
    await expect(
      PaymentMethod.on(mounted).where(impostor({ floor: 7 })).all()
    ).rejects.toThrow(/not the one mounted under that wire name/);
  });
});

// A derivation's dialect-independent half and its kysely binding, mounted
// through the one extension entry like custom-condition bindings.
const twice = Derivation.define("test.twice", [Column.Int32, Column.Int64.number])<{
  readonly by: number;
}>((value, { by }) => value * by).output(Column.Int64.number);
const twiceKysely = KyselyAdapter.Derivation.define(
  twice,
  ({ by }) => (of) => (eb, sqlTag) => sqlTag`(${of(eb, sqlTag)} * ${by})`,
);
const twiceDerivations = { name: "test.twice-derivations", derivations: [twiceKysely] };
const amountTwice = (by: number): Query.StatementOperand =>
  Derived.node(twice[Derived.ref], { by }, { column: "amount" }, "int32", Column.Int64.number, "test");

describe("custom conditions declaring their column args", () => {
  test("an arg named in `columns` is qualified under a join and an alias", async () => {
    const kindIs = Condition.custom("test.kindIs")<{ column: string; kind: string }>({
      matches: (row, { column, kind }) => row[column] === kind,
      columns: ["column"],
    });
    const binding = KyselyAdapter.Condition.custom(
      kindIs,
      ({ column, kind }) =>
        (eb, sqlTag) =>
          sqlTag<SqlBool>`${eb.ref(column)} = ${kind}`,
    );
    const mounted = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [{ name: "test.kindIs", conditions: [binding] }],
    });
    // `kind` exists on both sides of the self-join: unqualified it is ambiguous
    const joined = await db
      .selectFrom("payment_methods")
      .innerJoin("payment_methods as other", "other.id", "payment_methods.id")
      .where(mounted.filter(PaymentMethod.where(kindIs({ column: "kind", kind: "bank" }))))
      .select("payment_methods.id")
      .orderBy("payment_methods.id")
      .execute();
    expect(joined.map((r: any) => r.id)).toEqual([3, 4]);
    const aliased = await db
      .selectFrom("payment_methods as pm")
      .where(mounted.filter(PaymentMethod.where(kindIs({ column: "kind", kind: "card" })), "pm"))
      .select("pm.id")
      .orderBy("pm.id")
      .execute();
    expect(aliased.map((r: any) => r.id)).toEqual([1, 2]);
  });
});

describe("derivations on real SQL", () => {
  test("a mounted binding compiles a derived operand in where and order", async () => {
    const mounted = new KyselyAdapter(db, { dialect: "postgres", plugins: [twiceDerivations] });
    // hand-built IR: no builder emits a third-party derivation yet
    const rows = await Statements.select(mounted, {
      type: "select",
      model: "Charge",
      table: "charges",
      conditions: [{ operand: amountTwice(2), op: "gte", value: 100 }],
      order: [{ operand: amountTwice(-1), direction: "asc" }],
      includes: [],
    });
    expect(rows.map((r) => r.id)).toEqual([1, 2]);
  });

  test("an unmounted derivation is refused loudly, naming it", async () => {
    await expect(
      Statements.select(adapter, {
        type: "select",
        model: "Charge",
        table: "charges",
        conditions: [{ operand: amountTwice(2), op: "gte", value: 100 }],
        order: [],
        includes: [],
      }),
    ).rejects.toThrow(/no binding mounted for the derivation "test\.twice"/);
  });

  test("refuses two different definitions under one wire name at mount", () => {
    const impostor = Derivation.define("test.twice", Column.Int32)<{
      readonly by: number;
    }>().output(Column.Int64.number);
    const impostorBinding = KyselyAdapter.Derivation.define(impostor, () => (of) => of);
    expect(
      () =>
        new KyselyAdapter(db, {
          dialect: "postgres",
          plugins: [twiceDerivations, { name: "test.impostor", derivations: [impostorBinding] }],
        }),
    ).toThrow(/two different derivations.*"test\.twice".*"test\.twice-derivations" and "test\.impostor"/s);
  });

  const kindAmong = (list: readonly string[]): Query.StatementOperand =>
    Derived.node(Derivation.among[Derived.ref], { list }, { column: "kind" }, "text", Column.Int32, "test");

  test("among is mounted by default: 0-based position, NULL on a miss", async () => {
    const rows = await Statements.select(adapter, {
      type: "select",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [],
      order: [
        { operand: kindAmong(["card", "bank"]), direction: "asc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
      includes: [],
    });
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3, 4]);
    const reversed = await Statements.select(adapter, {
      type: "select",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [{ operand: kindAmong(["bank", "card"]), op: "eq", value: 0 }],
      order: [{ operand: { column: "id" }, direction: "asc" }],
      includes: [],
    });
    expect(reversed.map((r) => r.id)).toEqual([3, 4]);
    // a value outside the list is NULL: it fails every comparison, and
    // sorts by the dialect's NULL placement (Postgres: last ascending)
    const partial = await Statements.select(adapter, {
      type: "select",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [],
      order: [
        { operand: kindAmong(["bank"]), direction: "asc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
      includes: [],
    });
    expect(partial.map((r) => r.id)).toEqual([3, 4, 1, 2]);
    const none = await Statements.select(adapter, {
      type: "select",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [{ operand: kindAmong(["bank"]), op: "gte", value: 0 }],
      order: [{ operand: { column: "id" }, direction: "asc" }],
      includes: [],
    });
    expect(none.map((r) => r.id)).toEqual([3, 4]);
  });

  test("among over boolean and integer columns: the Postgres array takes the list's type", async () => {
    const betaAmong = Derived.node(
      Derivation.among[Derived.ref],
      { list: [true, false] },
      { column: "beta" },
      "boolean",
      Column.Int32,
      "test",
    );
    const features = await Statements.select(adapter, {
      type: "select",
      model: "Feature",
      table: "features",
      conditions: [],
      order: [
        { operand: betaAmong, direction: "asc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
      includes: [],
    });
    expect(features.map((r) => r.id)).toEqual([2, 1, 3]);
    const countAmong = Derived.node(
      Derivation.among[Derived.ref],
      { list: [2, 10, 7] },
      { column: "charges_count" },
      "int32",
      Column.Int32,
      "test",
    );
    const methods = await Statements.select(adapter, {
      type: "select",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [],
      order: [
        { operand: countAmong, direction: "asc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
      includes: [],
    });
    // charges_count 0 (id 2) is outside the list: NULL, last ascending
    expect(methods.map((r) => r.id)).toEqual([3, 1, 4, 2]);
  });

  test("dropping the defaults drops among, and the refusal names it", async () => {
    const bare = new KyselyAdapter(db, { dialect: "postgres", plugins: () => [] });
    await expect(
      Statements.select(bare, {
        type: "select",
        model: "PaymentMethod",
        table: "payment_methods",
        conditions: [],
        order: [{ operand: kindAmong(["card", "bank"]), direction: "asc" }],
        includes: [],
      }),
    ).rejects.toThrow(/no binding mounted for the derivation "orm\.list\.among"/);
  });
});

// Column.declarationOrder on real SQL: the same two fixtures as the
// FakeAdapter suite (tests/runtime/declaration-order.test.ts), declared
// privately like the custom-condition models above.
class OrderedPaymentMethod extends Model.define(
  "OrderedPaymentMethod",
  "payment_methods",
  {
    id: Column.Int32,
    kind: Column.Literal("card", "bank").pipe(Column.declarationOrder),
    status: Column.Literal("ok", "expired"),
    chargesCount: Column.Int32,
  },
).base() {}

class OrderedNote extends Model.define("OrderedNote", "notes", {
  id: Column.Int32,
  subjectType: Column.Nullable(
    Column.Literal("PaymentMethod", "User").pipe(Column.declarationOrder),
  ),
  body: Column.String,
}).base() {}

describe("derived positions on real SQL", () => {
  const twiceNode = (of: Query.StatementOperand, by: number) =>
    JSON.parse(
      JSON.stringify({ derived: { of, name: "test.twice", args: { by }, kind: "int64" } }),
    ) as unknown;

  test("a derived group key buckets by the derived value and decodes through the output column", async () => {
    const mounted = new KyselyAdapter(db, { dialect: "postgres", plugins: [twiceDerivations] });
    const groups = await Charge.on(mounted)
      .groupBy((c) => twice(c.amount, { by: 2 }))
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect([...groups.keys()].sort((a, b) => a! - b!)).toEqual([50, 100, 200]);
    expect(groups.get(200)).toEqual({ n: 1 });
    const byTuple = await PaymentMethod.on(mounted)
      .groupBy((pm) => [pm.kind, twice(pm.chargesCount, { by: 1 })])
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(byTuple.get(["card", 10])).toEqual({ n: 1 });
  });

  test("aggregates over a derivation carry the declared kind and fold the derived value", async () => {
    const mounted = new KyselyAdapter(db, { dialect: "postgres", plugins: [twiceDerivations] });
    const groups = await Charge.on(mounted)
      .groupBy((c) => c.paymentMethodId)
      .aggregate((g) => ({
        total: g.sum((c) => twice(c.amount, { by: 2 })),
        top: g.max((c) => twice(c.amount, { by: 2 })),
      }))
      .having((g) => g.sum((c) => twice(c.amount, { by: 2 })).gt(100))
      .all();
    expect(groups.get(1)).toEqual({ total: 300, top: 200 });
    expect(groups.get(3)).toBeUndefined();
    expect(await Charge.on(mounted).sum((c) => twice(c.amount, { by: 2 }))).toBe(350);
  });

  test("scalars: inside a singular path's select, inside a plural pick, and over an aggregate", async () => {
    const mounted = new KyselyAdapter(db, { dialect: "postgres", plugins: [twiceDerivations] });
    const inside = await Charge.on(mounted)
      .where((c) => twice(c.paymentMethod.chargesCount, { by: 2 }).gte(20))
      .order((c) => c.id)
      .all();
    expect(inside.map((c) => c.id)).toEqual([1, 2]);
    const plural = await PaymentMethod.on(mounted)
      .where((pm) => pm.charges.sum((c) => twice(c.amount, { by: 2 })).gte(300))
      .all();
    expect(plural.map((pm) => pm.id)).toEqual([1]);
    const over = await PaymentMethod.on(mounted)
      .where((pm) => twice(pm.charges.count(), { by: 10 }).gte(pm.chargesCount))
      .order((pm) => twice(pm.charges.count(), { by: -1 }))
      .order((pm) => pm.id)
      .all();
    expect(over.map((pm) => pm.id)).toEqual([1, 3, 2]);
    void twiceNode;
  });

  test("projection: derived entries decode through their output column; distinct dedupes", async () => {
    const mounted = new KyselyAdapter(db, { dialect: "postgres", plugins: [twiceDerivations] });
    const rows = await Charge.on(mounted)
      .select((c) => ({
        id: c.id,
        twice: twice(c.amount, { by: 2 }),
        n: twice(c.paymentMethod.chargesCount, { by: 1 }),
      }))
      .order((c) => c.id)
      .all();
    expect(rows).toEqual([
      { id: 1, twice: 200, n: 10 },
      { id: 2, twice: 100, n: 10 },
      { id: 3, twice: 50, n: 2 },
    ]);
    const over = await PaymentMethod.on(mounted)
      .select((pm) => ({ id: pm.id, over: twice(pm.charges.count(), { by: 10 }) }))
      .order((pm) => pm.id)
      .all();
    expect(over).toEqual([
      { id: 1, over: 20 },
      { id: 2, over: 0 },
      { id: 3, over: 10 },
      { id: 4, over: 0 },
    ]);
    const distinct = await Charge.on(mounted)
      .select((c) => ({ pm: twice(c.paymentMethodId, { by: 1 }) }))
      .distinct()
      .all();
    expect(distinct.map((r) => r.pm).sort()).toEqual([1, 3]);
  });

  test("the buckets form keys an opaque derivation in the database", async () => {
    const opaqueKey = Derivation.define("test.opaqueKey", Column.Int32)<
      Record<string, never>
    >().output(Column.Int32);
    const binding = KyselyAdapter.Derivation.define(
      opaqueKey,
      () => (of) => (eb, sqlTag) => sqlTag`(${of(eb, sqlTag)} * 2)`,
    );
    const bound = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [{ name: "test.opaque", derivations: [binding] }],
    });
    const buckets = await Charge.on(bound).groupBy((c) => opaqueKey(c.amount)).all();
    expect([...buckets.keys()].sort((a, b) => a! - b!)).toEqual([50, 100, 200]);
    expect(buckets.get(200)!.map((c) => c.id)).toEqual([1]);
  });
});

describe("Column.declarationOrder on real SQL", () => {
  afterEach(async () => {
    await resetTables();
  });

  test("order and gt agree with FakeAdapter", async () => {
    const sqlRows = await OrderedPaymentMethod.on(adapter)
      .order((pm) => pm.kind)
      .order((pm) => pm.id)
      .all();
    const fake = new FakeAdapter(seed(), { models: [OrderedPaymentMethod] });
    const fakeRows = await OrderedPaymentMethod.on(fake)
      .order((pm) => pm.kind)
      .order((pm) => pm.id)
      .all();
    expect(sqlRows.map((pm) => pm.id)).toEqual([1, 2, 3, 4]);
    expect(fakeRows.map((pm) => pm.id)).toEqual(sqlRows.map((pm) => pm.id));
    const after = await OrderedPaymentMethod.on(adapter)
      .where((pm) => pm.kind.gt("card"))
      .order((pm) => pm.id)
      .all();
    expect(after.map((pm) => pm.id)).toEqual([3, 4]);
  });

  test("a declared-order column with NULLs sorts by the dialect rule on both executors", async () => {
    await db
      .insertInto("notes")
      .values({ id: 9, subject_type: null, subject_id: null, body: "n" })
      .execute();
    const sqlIds = (
      await OrderedNote.on(adapter)
        .order((n) => n.subjectType)
        .order((n) => n.id)
        .all()
    ).map((n) => n.id);
    const fake = new FakeAdapter(
      { notes: await db.selectFrom("notes").selectAll().execute() },
      { models: [OrderedNote] },
    );
    const fakeIds = (
      await OrderedNote.on(fake)
        .order((n) => n.subjectType)
        .order((n) => n.id)
        .all()
    ).map((n) => n.id);
    expect(fakeIds).toEqual(sqlIds);
    expect(sqlIds).toEqual([2, 1, 3, 4, 5, 9]);
  });
});

describe("aggregation on real SQL", () => {
  test("count, sum, and avg carry their declared kind and decode through it", async () => {
    // int8 comes back from the driver as text or a bigint depending on the
    // parser; the cast plus the Int64.number decode makes that invisible.
    const whole = await PaymentMethod.on(capturing).sum((pm) => pm.chargesCount);
    expect(whole).toBe(19);
    expect(typeof whole).toBe("number");
    expect(await PaymentMethod.on(capturing).avg((pm) => pm.chargesCount)).toBe(4.75);
    const grouped = await PaymentMethod.on(capturing)
      .groupBy((pm) => pm.kind)
      .aggregate((g) => ({
        n: g.count(),
        total: g.sum((pm) => pm.chargesCount),
        mean: g.avg((pm) => pm.chargesCount),
        top: g.max((pm) => pm.chargesCount),
      }))
      .all();
    expect(grouped.get("card")).toEqual({ n: 2, total: 10, mean: 5, top: 10 });
    const sql = capturedSql.at(-1)!;
    expect(sql).toMatch(/count\(\*\)::bigint/);
    expect(sql).toMatch(/sum\("charges_count"\)::bigint/);
    expect(sql).toMatch(/avg\("charges_count"\)::double precision/);
    expect(sql).not.toMatch(/max\("charges_count"\)::/);
  });

  test("whole-relation verbs decode pg's string aggregates", async () => {
    // pg returns sum(int) as bigint and avg as numeric — strings on the
    // wire; the entry codecs land them as numbers.
    expect(await PaymentMethod.on(adapter).sum((pm) => pm.chargesCount)).toBe(19);
    expect(await PaymentMethod.on(adapter).avg((pm) => pm.chargesCount)).toBe(4.75);
    expect(await PaymentMethod.on(adapter).min((pm) => pm.chargesCount)).toBe(0);
    expect(await PaymentMethod.on(adapter).max((pm) => pm.status)).toBe("ok");
    expect(await PaymentMethod.on(adapter).cards().sum((pm) => pm.chargesCount)).toBe(
      10,
    );
    // SQL's empty-set semantics come back honestly
    expect(
      await PaymentMethod.on(adapter)
        .where((pm) => pm.chargesCount.gt(100))
        .sum((pm) => pm.chargesCount),
    ).toBeNull();
  });

  test("buckets are a client-side reshape of the ordinary select", async () => {
    const groups = await PaymentMethod.on(adapter)
      .ok()
      .includes({ charges: {} })
      .groupBy((pm) => pm.kind)
      .all();
    expect(groups.get("card")!.map((pm) => pm.id)).toEqual([1]);
    expect(groups.get("bank")!.map((pm) => pm.id)).toEqual([3]);
    // records, preloads and all
    expect(groups.get("card")![0]!.charges.map((c) => c.amount)).toEqual([100, 50]);
  });

  test("aggregate collapses via GROUP BY, having filters, keys decode", async () => {
    const rows = await PaymentMethod.on(adapter)
      .groupBy((pm) => pm.kind)
      .aggregate((g) => ({
        n: g.count(),
        total: g.sum((pm) => pm.chargesCount),
        top: g.max((pm) => pm.chargesCount),
      }))
      .all();
    expect(rows.get("card")).toEqual({ n: 2, total: 10, top: 10 });
    expect(rows.get("bank")).toEqual({ n: 2, total: 9, top: 7 });
    const filtered = await PaymentMethod.on(adapter)
      .groupBy((pm) => [pm.kind, pm.status])
      .aggregate((g) => ({ n: g.count() }))
      .having((g) => g.count().gte(1))
      .having((g) => g.max((pm) => pm.chargesCount).gte(7))
      .all();
    expect([...filtered.keys()].sort()).toEqual([
      ["bank", "expired"],
      ["card", "ok"],
    ]);
    expect(filtered.get(["card", "ok"])).toEqual({ n: 1 });
  });

  test("NULL keys group together; semi-join conditions ride the WHERE inline", async () => {
    const byType = await Note.on(adapter)
      .groupBy((n) => n.subjectType)
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(byType.get(null)).toEqual({ n: 1 });
    expect(byType.get("User")).toEqual({ n: 3 });
    const withSemiJoin = await User.on(adapter)
      .where((u) => u.paymentMethods.some(PaymentMethod.scopes.ok))
      .groupBy((u) => u.role)
      .aggregate((g) => ({ n: g.count() }))
      .all();
    // only user 1 has an ok payment method — the member group never forms
    expect(withSemiJoin.get("admin")).toEqual({ n: 1 });
    expect(withSemiJoin.size).toBe(1);
  });
});

describe("association scalars on real SQL", () => {
  test("a count scalar compares as int64 and decodes to a number", async () => {
    const rows = await PaymentMethod.on(capturing)
      .select((pm) => ({ n: pm.charges.count() }))
      .order((pm) => pm.id)
      .all();
    expect(rows.map((r) => r.n)).toEqual([2, 0, 1, 0]);
    expect(rows.every((r) => typeof r.n === "number")).toBe(true);
    expect(capturedSql.at(-1)!).toMatch(/count\(\*\)::bigint/);
  });

  test("aggregate filters: values, own-column comparisons, empty-set NULLs", async () => {
    expect(
      (
        await PaymentMethod.on(adapter)
          .where((pm) => pm.charges.count().gte(2))
          .all()
      ).map((m) => m.id),
    ).toEqual([1]);
    // scalar vs the builder's own column — compiled as
    // (SELECT sum(amount) ...) > payment_methods.charges_count
    expect(
      (
        await PaymentMethod.on(adapter)
          .where((pm) => pm.charges.sum((c) => c.amount).gt(pm.chargesCount))
          .all()
      ).map((m) => m.id),
    ).toEqual([1, 3]);
    // SQL's empty-set semantics: NULL sums fail comparisons, isNull probes
    expect(
      (
        await PaymentMethod.on(adapter)
          .where((pm) => pm.charges.sum((c) => c.amount).gte(0))
          .all()
      ).map((m) => m.id),
    ).toEqual([1, 3]);
    expect(
      (
        await PaymentMethod.on(adapter)
          .where((pm) => pm.charges.sum((c) => c.amount).isNull())
          .all()
      ).map((m) => m.id),
    ).toEqual([2, 4]);
  });

  test("through counts are distinct by target, scope filters included", async () => {
    // user 1 holds two memberships to org 1: EXISTS-reached targets never
    // multiply, so the count is 2 (orgs 1 and 2), not 3
    expect(
      (
        await User.on(adapter)
          .where((u) => u.organizations.count().gte(2))
          .all()
      ).map((u) => u.id),
    ).toEqual([1]);
    expect(
      (
        await User.on(adapter)
          .where((u) => u.organizations.count(Organization.scopes.pro).eq(1))
          .all()
      ).map((u) => u.id),
    ).toEqual([1, 2]);
  });

  test("singular paths flatten; >1 rows raises pg's own error", async () => {
    expect(
      (
        await User.on(adapter)
          .where((u) => u.profile.bio.isNotNull())
          .all()
      ).map((u) => u.id),
    ).toEqual([1]);
    expect(
      (
        await Charge.on(adapter)
          .where((c) => c.paymentMethod.user.email.eq("a@x.com"))
          .all()
      ).map((c) => c.id),
    ).toEqual([1, 2, 3]);
    // user 1 has two notes behind the singular as-routed member — postgres
    // raises exactly the error the matcher mirrors
    await expect(
      User.on(adapter)
        .where((u) => u.pinnedNote.body.eq("self note"))
        .all(),
    ).rejects.toThrow(/more than one row/);
  });

  test("ordering by scalars: aggregates, path columns, NULL placement", async () => {
    expect(
      (
        await PaymentMethod.on(adapter)
          .order((pm) => pm.charges.count(), "desc")
          .order((pm) => pm.id)
          .all()
      ).map((m) => m.id),
    ).toEqual([1, 3, 2, 4]);
    // user 2 has no profile: NULL sorts last ascending, first descending
    // (postgres defaults — the dialect's placement, not the ORM's)
    expect(
      (await User.on(adapter).order((u) => u.profile.bio).all()).map(
        (u) => u.id,
      ),
    ).toEqual([1, 2]);
    expect(
      (
        await User.on(adapter)
          .order((u) => u.profile.bio, "desc")
          .all()
      ).map((u) => u.id),
    ).toEqual([2, 1]);
  });

  test("every: vacuous truth and scope-expression filters", async () => {
    expect(
      (
        await PaymentMethod.on(adapter)
          .where((pm) => pm.charges.every((c) => c.amount.gte(50)))
          .all()
      ).map((m) => m.id),
    ).toEqual([1, 2, 4]);
    expect(
      (
        await User.on(adapter)
          .where((u) => u.organizations.every(Organization.scopes.pro))
          .all()
      ).map((u) => u.id),
    ).toEqual([2]);
  });

  test("filterAs follows scalar outer refs to the alias", async () => {
    Orm.configure({ adapter });
    const scalarFiltered = PaymentMethod.where((pm) =>
      pm.charges.sum((c) => c.amount).gt(pm.chargesCount),
    ) as any;
    const rows = await adapter.db
      .selectFrom("payment_methods as pm")
      .selectAll()
      .where(scalarFiltered.filterAs("pm"))
      .execute();
    expect(rows.map((r: any) => r.id).sort()).toEqual([1, 3]);
  });
});

describe("aggregate preloads on real SQL", () => {
  test("counts batch per level and serve synchronously", async () => {
    const users = await User.on(adapter)
      .includes({
        paymentMethods: Preload.aggregate(PaymentMethod, (p) => [
          p.count(),
          p.cards().count(),
        ]),
      })
      .order((u) => u.id)
      .all();
    expect(users.map((u) => u.paymentMethods.count())).toEqual([3, 1]);
    expect(
      users.map((u) => u.paymentMethods.cards().count()),
    ).toEqual([2, 0]);
    // Awaiting a served aggregate is the same value, no round trip.
    expect(await users[0]!.paymentMethods.count()).toBe(3);
  });

  test("through aggregates never multiply across join-row fan-out", async () => {
    // User 1 holds TWO memberships to organization 1: counts and sums are
    // over distinct targets — the case the scalar's EXISTS emission exists
    // for.
    const user = (await User.on(adapter)
      .includes({
        organizations: Preload.aggregate(Organization, (o) => [
          o.count(),
          o.sum((x) => x.id),
        ]),
      })
      .includes({
        features: Preload.aggregate(Feature, (f) => f.count()),
      })
      .find(1))!;
    expect(user.organizations.count()).toBe(2);
    expect(user.organizations.sum((o) => o.id)).toBe(3); // 1 + 2, once
    expect(user.features.count()).toBe(2); // multi-hop, distinct
  });

  test("aggregates nest under record branches; empty sets follow SQL", async () => {
    const user = (await User.on(adapter)
      .includes({
        paymentMethods: {
          charges: Preload.aggregate(Charge, (c) =>
            c.sum((x) => x.amount),
          ),
        },
      })
      .find(1))!;
    const sums = [...user.paymentMethods]
      .sort((a, b) => a.id - b.id)
      .map((pm) => pm.charges.sum((c) => c.amount));
    expect(sums).toEqual([150, null, 25]); // pm 2 has no charges → null
  });
});

class TemporalEvent extends Model.define("TemporalEvent", "temporal_events", {
  id: Column.Int32,
  at: Column.Instant, //          timestamptz
  onDay: Column.PlainDate, //     date
  wall: Column.PlainDateTime, //  timestamp (without time zone)
  tod: Column.PlainTime, //       time
}).base() {}

describe("temporal columns on real SQL", () => {
  beforeAll(async () => {
    await sql`create table temporal_events (
      id integer primary key,
      at timestamptz not null,
      on_day date not null,
      wall timestamp not null,
      tod time not null
    )`.execute(db);
    await sql`insert into temporal_events values
      (1, '2026-01-01T12:30:00.123+05:30', '2026-01-01', '2026-01-01 12:30:00.5', '12:34:56.789'),
      (2, '2026-02-01T00:00:00Z',          '2026-02-01', '2026-02-01 08:15:00',   '23:59:59')
    `.execute(db);
  });

  test("each column type round-trips into its Temporal type", async () => {
    const [a, b] = await TemporalEvent.on(adapter).order((e) => e.id).all();
    // timestamptz → Instant: the +05:30 input is the same absolute time
    expect(a!.at.toString()).toBe("2026-01-01T07:00:00.123Z");
    // date → PlainDate; timestamp → PlainDateTime (the wall clock survives,
    // whatever zone the test runs in); time → PlainTime
    expect(a!.onDay.toString()).toBe("2026-01-01");
    expect(a!.wall.toString()).toBe("2026-01-01T12:30:00.5");
    expect(a!.tod.toString()).toBe("12:34:56.789");
    expect(b!.at.toString()).toBe("2026-02-01T00:00:00Z");
  });

  test("Temporal condition values bind as ISO text and filter in SQL", async () => {
    const later = await TemporalEvent.on(adapter)
      .where((e) => e.at.gt(Temporal.Instant.from("2026-01-15T00:00:00Z")))
      .all();
    expect(later.map((e) => e.id)).toEqual([2]);
    const day = await TemporalEvent.on(adapter)
      .where((e) => e.onDay.eq(Temporal.PlainDate.from("2026-01-01")))
      .all();
    expect(day.map((e) => e.id)).toEqual([1]);
    const morning = await TemporalEvent.on(adapter)
      .where((e) => e.tod.lt(Temporal.PlainTime.from("13:00")))
      .all();
    expect(morning.map((e) => e.id)).toEqual([1]);
  });

  test("aggregates and writes speak Temporal too", async () => {
    const newest = await TemporalEvent.on(adapter).max((e) => e.at);
    expect(newest!.toString()).toBe("2026-02-01T00:00:00Z");
    const affected = await TemporalEvent.on(adapter)
      .where({ id: 2 })
      .updateAll({ at: Temporal.Instant.from("2026-03-01T00:00:00Z") });
    expect(affected).toBe(1);
    const updated = (await TemporalEvent.on(adapter).findBy({ id: 2 }))!;
    expect(updated.at.toString()).toBe("2026-03-01T00:00:00Z");
  });
});

class Happening extends Model.define("Happening", "happenings", {
  id: Column.Int32,
  at: Column.Nullable(Column.Instant),
}).base() {}

describe("Derivation.startOf on real SQL", () => {
  // America/Chicago in 2026: clocks go forward on 2026-03-08 at 08:00Z
  // (02:00 CST becomes 03:00 CDT) and back on 2026-11-01 at 07:00Z (02:00
  // CDT becomes 01:00 CST). 2026-01-01 is a Thursday.
  const happenings: readonly (readonly [number, string | null])[] = [
    [1, "2026-03-08T07:30:00Z"], // 01:30 CST, before the forward change
    [2, "2026-03-08T08:30:00Z"], // 03:30 CDT, after it
    [3, "2026-11-01T06:30:00Z"], // 01:30 CDT, the first 01:30 of the day
    [4, "2026-11-01T07:30:00Z"], // 01:30 CST, the second
    [5, "2026-01-01T12:00:00Z"], // a Thursday whose week began last year
    [6, "2026-01-01T03:00:00Z"], // still 2025 in Chicago
    [7, "2026-03-08T12:00:00Z"], // Havana's midnight did not occur this day
    [8, null],
    [9, "2026-10-03T15:45:00Z"], // Lord Howe's clocks go forward by half an hour
    [10, "2026-04-04T15:15:00Z"], // and back by half an hour
  ];
  const fake = () =>
    new FakeAdapter(
      { happenings: happenings.map(([id, at]) => ({ id, at: at === null ? null : Temporal.Instant.from(at) })) },
      { models: [Happening] },
    );
  const zones = ["America/Chicago", "America/Havana", "Asia/Kolkata", "Australia/Lord_Howe", "UTC"] as const;
  const starts = async (on: Adapter, unit: Derived.StartOfUnit, timeZone: string) =>
    (
      await Happening.on(on)
        .select((h) => ({ id: h.id, start: Derivation.startOf(h.at, { unit, timeZone }) }))
        .order((h) => h.id)
        .all()
    ).map((row) => [row.id, row.start?.toString() ?? null]);

  beforeAll(async () => {
    await sql`create table happenings (id integer primary key, at timestamptz)`.execute(db);
    for (const [id, at] of happenings)
      await sql`insert into happenings values (${id}, ${at}::timestamptz)`.execute(db);
  });

  test("the database and the matcher agree for every unit in every zone", async () => {
    for (const timeZone of zones)
      for (const unit of Derived.startOfUnits)
        expect(await starts(adapter, unit, timeZone), `${unit} in ${timeZone}`).toEqual(
          await starts(fake(), unit, timeZone),
        );
  });

  test("a daylight-saving change day in both directions, and a week that spans a year boundary", async () => {
    const chicago = async (unit: Derived.StartOfUnit) =>
      Object.fromEntries(await starts(adapter, unit, "America/Chicago")) as { [id: number]: string | null };
    const day = await chicago("day");
    // the day the clocks go forward is 23 hours long, and starts at 00:00 CST
    expect([day[1], day[2]]).toEqual(["2026-03-08T06:00:00Z", "2026-03-08T06:00:00Z"]);
    // the day they go back starts at 00:00 CDT
    expect([day[3], day[4]]).toEqual(["2026-11-01T05:00:00Z", "2026-11-01T05:00:00Z"]);
    const hour = await chicago("hour");
    expect([hour[1], hour[2]]).toEqual(["2026-03-08T07:00:00Z", "2026-03-08T08:00:00Z"]);
    // each 01:30 of the day the clocks go back starts its own hour
    expect([hour[3], hour[4]]).toEqual(["2026-11-01T06:00:00Z", "2026-11-01T07:00:00Z"]);
    const week = await chicago("week");
    // a Monday start: the week of Thursday 2026-01-01 began on 2025-12-29
    expect([week[5], week[6]]).toEqual(["2025-12-29T06:00:00Z", "2025-12-29T06:00:00Z"]);
    expect(week[1]).toBe("2026-03-02T06:00:00Z");
    expect((await chicago("month"))[6]).toBe("2025-12-01T06:00:00Z");
    const year = await chicago("year");
    expect([year[5], year[6], year[8]]).toEqual(["2026-01-01T06:00:00Z", "2025-01-01T06:00:00Z", null]);
    // an hour stays on the grid of the offset the instant has
    const lordHowe = Object.fromEntries(await starts(adapter, "hour", "Australia/Lord_Howe"));
    expect([lordHowe[9], lordHowe[10]]).toEqual(["2026-10-03T15:00:00Z", "2026-04-04T14:30:00Z"]);
  });

  test("where, order, group keys with aggregate, and annotations", async () => {
    const day = (h: { at: Parameters<typeof Derivation.startOf>[0] }) =>
      Derivation.startOf(h.at, { unit: "day", timeZone: "America/Chicago" });
    for (const on of [adapter, fake()]) {
      const filtered = await Happening.on(on)
        .where((h) => day(h).eq(Temporal.Instant.from("2026-11-01T05:00:00Z")))
        .order((h) => h.id)
        .all();
      expect(filtered.map((h) => h.id)).toEqual([3, 4]);
      const ordered = await Happening.on(on)
        .where((h) => h.at.isNotNull())
        .order((h) => day(h), "desc")
        .order((h) => h.id)
        .all();
      expect(ordered.map((h) => h.id)).toEqual([3, 4, 9, 10, 1, 2, 7, 5, 6]);
      const groups = await Happening.on(on)
        .groupBy((h) => day(h))
        .aggregate((g) => ({ n: g.count() }))
        .all();
      expect(groups.get(Temporal.Instant.from("2026-03-08T06:00:00Z"))).toEqual({ n: 3 });
      expect(groups.get(Temporal.Instant.from("2025-12-31T06:00:00Z"))).toEqual({ n: 1 });
      expect(groups.get(null)).toEqual({ n: 1 });
      const annotated = await Happening.on(on)
        .annotate((h) => ({ day: day(h) }))
        .order((h) => h.id)
        .all();
      expect(annotated.map((h) => h.day?.toString() ?? null).slice(4, 8)).toEqual([
        "2026-01-01T06:00:00Z",
        "2025-12-31T06:00:00Z",
        "2026-03-08T06:00:00Z",
        null,
      ]);
    }
  });

  test("a MySQL-declared adapter carries no binding and refuses by name", async () => {
    const mysql = new KyselyAdapter(db, { dialect: "mysql" });
    await expect(
      Happening.on(mysql)
        .where((h) => Derivation.startOf(h.at, { unit: "day", timeZone: "UTC" }).isNotNull())
        .all(),
    ).rejects.toThrow(/no binding mounted for the derivation "orm\.time\.startOf"/);
  });
});

describe("translate-driver-dates against real driver Dates", () => {
  // The shared `db` configures PGlite's parsers to text (the blessed route).
  // Here we use a DEFAULT-parser PGlite — a real Date-minting driver — and
  // mount the plugin to convert those Dates instead. Same round-trip result,
  // via the fallback path.
  let dateDb: Kysely<any>;
  let plugged: KyselyAdapter<any, "postgres">;

  beforeAll(async () => {
    dateDb = new Kysely({ dialect: pgliteDialect(new PGlite()) });
    await sql`create table plugin_events (
      id integer primary key,
      at timestamptz not null,
      on_day date not null,
      wall timestamp not null
    )`.execute(dateDb);
    await sql`insert into plugin_events values
      (1, '2026-01-01T12:30:00.123+05:30', '2026-01-01', '2026-01-01 12:30:00.5')
    `.execute(dateDb);
    plugged = new KyselyAdapter(dateDb, {
      dialect: "postgres",
      plugins: [translateDriverDates({ models: [PluginEvent], ...pglitePreset })],
    });
  });

  afterAll(async () => {
    await dateDb.destroy();
  });

  test("the default driver mints Dates, and the plugin converts them", async () => {
    // sanity: without the plugin, the default driver hands core a JS Date,
    // which fails decode (core is Date-free)
    const bare = new KyselyAdapter(dateDb, { dialect: "postgres" });
    await expect(PluginEvent.on(bare).all()).rejects.toThrow();

    // with the plugin mounted, each temporal column round-trips
    const e = (await PluginEvent.on(plugged).first())!;
    expect(e.at.toString()).toBe("2026-01-01T07:00:00.123Z"); // +05:30 → UTC
    expect(e.onDay.toString()).toBe("2026-01-01"); // date, PGlite UTC midnight
    expect(e.wall.toString()).toBe("2026-01-01T12:30:00.5"); // timestamp, local
  });
});

class PluginEvent extends Model.define("PluginEvent", "plugin_events", {
  id: Column.Int32,
  at: Column.Instant,
  onDay: Column.PlainDate,
  wall: Column.PlainDateTime,
}).base() {}

describe("projection on real SQL", () => {
  test("select: positional aliases, entry codecs (pg count/sum come back as strings)", async () => {
    const rows = await PaymentMethod.on(adapter)
      .where({ userId: 1 })
      .order((pm) => pm.id)
      .select((pm) => ({
        kind: pm.kind,
        n: pm.charges.count(),
        total: pm.charges.sum((c) => c.amount),
      }))
      .all();
    expect(rows).toEqual([
      { kind: "card", n: 2, total: 150 },
      { kind: "card", n: 0, total: null },
      { kind: "bank", n: 1, total: 25 },
    ]);
    // the raw driver value is a string/bigint; the entry codec fixes it
    expect(typeof rows[0]!.n).toBe("number");
    expect(typeof rows[0]!.total).toBe("number");
  });

  test("pluck: columns, singular paths, aggregates; ids", async () => {
    expect(
      await PaymentMethod.on(adapter)
        .where({ userId: 1 })
        .order((pm) => pm.id)
        .pluck((pm) => pm.kind),
    ).toEqual(["card", "card", "bank"]);
    expect(
      await PaymentMethod.on(adapter)
        .order((pm) => pm.id)
        .pluck((pm) => pm.user.email),
    ).toEqual(["a@x.com", "a@x.com", "a@x.com", "b@x.com"]);
    expect(
      await PaymentMethod.on(adapter)
        .order((pm) => pm.id)
        .pluck((pm) => pm.charges.count()),
    ).toEqual([2, 0, 1, 0]);
    expect(await User.on(adapter).admins().ids()).toEqual([1]);
  });

  test("distinct: SQL DISTINCT over the projected tuples, NULLs equal", async () => {
    const kinds = await PaymentMethod.on(adapter)
      .select((pm) => ({ k: pm.kind }))
      .distinct()
      .order((pm) => pm.kind)
      .all();
    expect(kinds).toEqual([{ k: "bank" }, { k: "card" }]);
    // notes: three "User" rows, one "PaymentMethod", one NULL — NULLs equal
    const types = await Note.on(adapter)
      .select((n) => ({ t: n.subjectType }))
      .distinct()
      .order((n) => n.subjectType)
      .all();
    expect(types).toEqual([{ t: "PaymentMethod" }, { t: "User" }, { t: null }]);
  });

  test("caller keys never reach SQL — 63-byte-unsafe keys round-trip", async () => {
    const prefixedA = `${"p".repeat(70)}a`;
    const prefixedB = `${"p".repeat(70)}b`;
    const rows = await PaymentMethod.on(adapter)
      .where({ id: 1 })
      .select((pm) => ({ [prefixedA]: pm.kind, [prefixedB]: pm.status }))
      .all();
    expect(rows).toEqual([{ [prefixedA]: "card", [prefixedB]: "ok" }]);
  });

  test("isomorphism: kysely and FakeAdapter project identically", async () => {
    const fake = new FakeAdapter(seed());
    const pick = (pm: any) => ({
      kind: pm.kind,
      n: pm.charges.count(),
      total: pm.charges.sum((c: any) => c.amount),
    });
    const viaSql = await PaymentMethod.on(adapter)
      .order((pm) => pm.id)
      .select(pick)
      .all();
    const viaFake = await PaymentMethod.on(fake)
      .order((pm) => pm.id)
      .select(pick)
      .all();
    expect(viaFake).toEqual(viaSql);
    // unordered: pg refuses ORDER BY columns outside a DISTINCT select
    // list — compare as sets
    const distinctSql = await PaymentMethod.on(adapter)
      .select((pm) => ({ k: pm.kind, n: pm.charges.count() }))
      .distinct()
      .all();
    const distinctFake = await PaymentMethod.on(fake)
      .select((pm) => ({ k: pm.kind, n: pm.charges.count() }))
      .distinct()
      .all();
    expect(new Set(distinctFake.map((row) => JSON.stringify(row)))).toEqual(
      new Set(distinctSql.map((row) => JSON.stringify(row))),
    );
  });
});

describe("forwarded scopes on real SQL", () => {
  test("a zero-condition scope's empty group compiles TRUE (eb.and([]) — pinned so a kysely upgrade can't regress it silently)", async () => {
    class Zero extends Model.define("ZeroSQL", "payment_methods", {
      id: Column.Int32,
    })
      .scope({ everything: (q) => q })
      .base() {}
    expect((await Zero.on(adapter).everything().all()).length).toBe(4);
  });

  test("carriers inside groups compile inline; filterAs follows outer refs into a group", async () => {
    // an untagged twin of Charge: the shared model's fk is tagged
    // "PaymentMethod.id", which the fk-tag check refuses against ScopedPM
    class TwinCharge extends Model.define("TwinCharge", "charges", {
      id: Column.Int32,
      paymentMethodId: Column.Int32,
      amount: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            paymentMethod = Association.belongsTo(ScopedPM);
          },
      )
      .base() {}
    class ScopedPM extends Model.define("ScopedPM", "payment_methods", {
      id: Column.Int32,
      kind: Column.Literal("card", "bank"),
      chargesCount: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            charges = Association.hasMany(TwinCharge, { inverse: (c) => c.paymentMethod });
          },
      )
      .scope({
        heavy: (q) =>
          q.where(
            Condition.native("payment_methods", (eb) =>
              eb("charges_count", ">", 5)
            )
          ),
        // association-touching bodies annotate the refs param (the
        // documented pattern — the define chain cannot see subclass fields)
        outspent: (q) =>
          q.where((pm: any) =>
            pm.charges.some((c: any) => c.amount.gt(pm.chargesCount))
          ),
      })
      .base() {}
    // a native inside an annexed group: the gate sees it, kysely compiles it
    expect((await ScopedPM.on(adapter).heavy().all()).map((m) => m.id)).toEqual(
      [1, 4]
    );
    // a correlated exists inside a group: executes inline, and filterAs
    // rewrites the outer refs INSIDE the group to the bound alias
    expect(
      (await ScopedPM.on(adapter).outspent().all()).map((m) => m.id)
    ).toEqual([1, 3]);
    Orm.configure({ adapter });
    const aliased = await adapter.db
      .selectFrom("payment_methods as pm")
      .selectAll()
      .where((ScopedPM.outspent() as any).filterAs("pm"))
      .execute();
    expect(aliased.map((r: any) => r.id).sort()).toEqual([1, 3]);
  });

  test("two edges over real SQL: arms resolve against the backend's defs — native bodies included", async () => {
    class EdgeClientPM extends Model.define("EdgePM", "payment_methods", {
      id: Column.Int32,
      kind: Column.Literal("card", "bank"),
    })
      .scope({ featured: (q) => q.where({ kind: "card" }) })
      .base() {}
    class EdgeServerPM extends Model.define("EdgePM", "payment_methods", {
      id: Column.Int32,
      kind: Column.Literal("card", "bank"),
    })
      .scope({
        // the backend's def is NATIVE-bodied: fine — it resolves and
        // executes entirely on the backend's own adapter
        featured: (q) =>
          q.where(
            Condition.native("payment_methods", (eb) =>
              eb("charges_count", ">", 5)
            )
          ),
      })
      .base() {}
    const backend = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [lowerScopes({ models: [EdgeServerPM] })],
    });
    const hop = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
    const client: Adapter = {
      capabilities: backend.capabilities,
      select: (q) => Statements.select(backend, hop(q)),
      count: (q) => Statements.count(backend, hop(q)),
      insert: (q) => Statements.insert(backend, hop(q)),
      update: (q) => Statements.update(backend, hop(q)),
      delete: (q) => Statements.delete_(backend, hop(q)),
      classifyError: (error) => backend.classifyError(error),
      plugins: [forwardScopes()],
    };
    expect(
      (await EdgeClientPM.on(client).featured().all()).map((m) => m.id)
    ).toEqual([1, 4]);
  });
});

describe("wire-form contract at the binder", () => {
  // The builders encode values at the door (Column.encode), so the IR is
  // plain JSON. Hand-built IR carrying an instance would otherwise be
  // JSON.stringified: a Temporal into a quoted ISO string Postgres rejects
  // with a cast error, a class instance into its own fields that a text
  // comparison mismatches with no error at all. Both are refused by name.
  const select = (value: unknown) =>
    adapter.select({
      type: "select",
      model: "User",
      table: "users",
      conditions: [{ operand: { column: "email" }, op: "eq", value }],
      order: [],
      includes: [],
    });

  test("a Temporal instance reaching the adapter unencoded is refused, not stringified", async () => {
    await expect(select(Temporal.Instant.from("2026-01-01T00:00:00Z"))).rejects.toThrow(
      /an Instant instance reached the wire unencoded/,
    );
  });

  test("a class instance is refused by name, including inside an in list", async () => {
    class Money {
      constructor(readonly cents: number) {}
    }
    await expect(select(new Money(5))).rejects.toThrow(/a Money instance reached the wire unencoded/);
    await expect(
      adapter.select({
        type: "select",
        model: "User",
        table: "users",
        conditions: [{ operand: { column: "email" }, op: "in", value: ["a@b.c", new Money(5)] }],
        order: [],
        includes: [],
      }),
    ).rejects.toThrow(/a Money instance reached the wire unencoded/);
  });
});

describe("custom columns on real SQL", () => {
  class RRule {
    constructor(readonly text: string) {}
  }
  class Money {
    constructor(readonly cents: number) {}
  }
  class Version {
    constructor(readonly major: number, readonly minor: number, readonly patch: number) {}
  }
  const Rule = Column.String.pipe(
    Column.decodeTo(Schema.instanceOf(RRule), { decode: (t) => new RRule(t), encode: (r) => r.text }),
  );
  const Cents = Column.Int32.pipe(
    Column.decodeTo(Schema.instanceOf(Money), { decode: (c) => new Money(c), encode: (m) => m.cents }),
  );
  const Release = Column.Json(
    Schema.Struct({ major: Schema.Number, minor: Schema.Number, patch: Schema.Number }),
  ).pipe(
    Column.decodeTo(Schema.instanceOf(Version), {
      decode: (s) => new Version(s.major, s.minor, s.patch),
      encode: (v) => ({ major: v.major, minor: v.minor, patch: v.patch }),
    }),
  );
  class CustomEvent extends Model.define("CustomEvent", "custom_events", {
    id: Column.Int32,
    rule: Rule,
    cents: Cents,
    version: Column.Nullable(Release),
  }).base() {}
  class Rating {
    constructor(readonly points: number, readonly note: string) {}
  }
  const Score = Column.Json(Schema.Struct({ points: Schema.optional(Schema.Number), note: Schema.String })).pipe(
    Column.decodeTo(Schema.instanceOf(Rating), {
      decode: (s) => new Rating(s.points ?? 0, s.note),
      encode: (r) => ({ points: r.points, note: r.note }),
    }),
    Column.sortKey((stored) => stored.points),
  );
  const Versioned = Column.Json(
    Schema.Struct({ major: Schema.Number, minor: Schema.Number, patch: Schema.Number }),
  ).pipe(
    Column.decodeTo(Schema.instanceOf(Version), {
      decode: (s) => new Version(s.major, s.minor, s.patch),
      encode: (v) => ({ major: v.major, minor: v.minor, patch: v.patch }),
    }),
    Column.sortKey((stored) => [stored.major, stored.minor, stored.patch]),
  );
  class Scored extends Model.define("Scored", "scored", {
    id: Column.Int32,
    score: Score,
    version: Versioned,
  }).base() {}

  beforeAll(async () => {
    await sql`create table custom_events (id integer primary key, rule text not null, cents integer not null, version jsonb)`.execute(db);
    await sql`insert into custom_events (id, rule, cents, version) values
      (1, 'FREQ=DAILY', 500, '{"major":1,"minor":2,"patch":3}'),
      (2, 'FREQ=WEEKLY', 250, '{"patch":0,"minor":9,"major":1}'),
      (3, 'FREQ=DAILY', 900, null)`.execute(db);
  });

  test("every seam agrees with the matcher: eq/neq/in on text, numeric, and json bases, order, min/max, groups, at", async () => {
    const fake = new FakeAdapter(
      { custom_events: await db.selectFrom("custom_events").selectAll().execute() },
      { models: [CustomEvent] },
    );
    const ids = async (relation: { all(): PromiseLike<readonly { id: number }[]> }) =>
      (await relation.all()).map((r) => r.id).sort();
    for (const executor of [adapter, fake]) {
      const on = CustomEvent.on(executor);
      expect(await ids(on.where((e) => e.rule.eq(new RRule("FREQ=DAILY"))))).toEqual([1, 3]);
      expect(await ids(on.where((e) => e.rule.neq(new RRule("FREQ=DAILY"))))).toEqual([2]);
      expect(await ids(on.where((e) => e.cents.in([new Money(250), new Money(900)])))).toEqual([2, 3]);
      expect(await ids(on.where((e) => e.cents.gt(new Money(300))))).toEqual([1, 3]);
      expect(await ids(on.where((e) => e.version.eq(new Version(1, 9, 0))))).toEqual([2]);
      expect(await ids(on.where((e) => e.version.at((f) => f.major).gt(1)))).toEqual([]);
      expect(await ids(on.where((e) => e.version.isNull()))).toEqual([3]);
      expect((await on.order((e) => e.cents, "desc").all()).map((e) => e.id)).toEqual([3, 1, 2]);
      expect(await on.max((e) => e.cents)).toEqual(new Money(900));
      expect((await on.min((e) => e.rule))!.text).toBe("FREQ=DAILY");
      const groups = await on.groupBy((e) => e.rule).aggregate((g) => ({ n: g.count() })).all();
      expect(groups.get(new RRule("FREQ=DAILY"))).toEqual({ n: 2 });
      const buckets = await on.groupBy((e) => e.version).all();
      expect(buckets.get(new Version(1, 2, 3))!.map((e) => e.id)).toEqual([1]);
      expect(buckets.get(null)!.map((e) => e.id)).toEqual([3]);
    }
    const [first] = await CustomEvent.on(adapter).order((e) => e.id).all();
    expect(first!.rule).toBeInstanceOf(RRule);
    expect(first!.cents).toEqual(new Money(500));
    expect(first!.version).toBeInstanceOf(Version);
  });

  test("sort keys: order and comparison agree with the matcher, including a missing path", async () => {
    await sql`create table scored (id integer primary key, score jsonb not null, version jsonb not null)`.execute(db);
    await sql`insert into scored (id, score, version) values
      (1, '{"points":80,"note":"b"}', '{"major":1,"minor":9,"patch":0}'),
      (2, '{"points":95,"note":"a"}', '{"major":1,"minor":10,"patch":0}'),
      (3, '{"note":"c"}', '{"major":2,"minor":0,"patch":0}')`.execute(db);
    const fake = new FakeAdapter({ scored: await db.selectFrom("scored").selectAll().execute() }, { models: [Scored] });
    for (const executor of [adapter, fake]) {
      const on = Scored.on(executor);
      expect((await on.order((s) => s.score).all()).map((s) => s.id)).toEqual([1, 2, 3]);
      expect((await on.order((s) => s.score, "desc").all()).map((s) => s.id)).toEqual([3, 2, 1]);
      expect((await on.order((s) => s.version, "desc").all()).map((s) => s.id)).toEqual([3, 2, 1]);
      expect((await on.where((s) => s.score.gt(new Rating(85, ""))).all()).map((s) => s.id)).toEqual([2]);
      expect((await on.where((s) => s.version.gt(new Version(1, 9, 0))).all()).map((s) => s.id).sort()).toEqual([2, 3]);
      expect((await on.where((s) => s.score.lt(new Rating(1000, ""))).all()).map((s) => s.id).sort()).toEqual([1, 2]);
    }
    capturedSql.length = 0;
    await Scored.on(capturing).order((s) => s.version, "desc").all();
    // one `#>>` read per path, cast to the leaf's wire kind, the paths bound as parameters
    expect(capturedSql.join("\n")).toMatch(
      /order by \("version" #>> array\[\$1\]::text\[\]\)::double precision desc, \("version" #>> array\[\$2\]::text\[\]\)::double precision desc, \("version" #>> array\[\$3\]::text\[\]\)::double precision desc/,
    );
  });

  test("updateAll writes the wire form", async () => {
    await CustomEvent.on(adapter).where({ id: 2 }).updateAll({ cents: new Money(275), version: new Version(2, 0, 0) });
    const row = await db.selectFrom("custom_events").selectAll().where("id", "=", 2).executeTakeFirstOrThrow();
    expect(row.cents).toBe(275);
    // jsonb re-spells its text on read, so the object form is the pin
    expect(JSON.parse(row.version as string)).toEqual({ major: 2, minor: 0, patch: 0 });
  });
});

describe("Condition.composite on real SQL", () => {
  class Point extends Model.define("Point", "points", {
    id: Column.Int32,
    a: Column.Nullable(Column.Int32),
    b: Column.Nullable(Column.Int32),
  }).base() {}

  beforeAll(async () => {
    await sql`create table points (id integer primary key, a integer, b integer)`.execute(db);
    await sql`insert into points (id, a, b) values (1, 1, null), (2, 1, 2), (3, 2, 0), (4, 0, 5), (5, null, 1)`.execute(db);
  });

  test("the null table holds on Postgres and the matcher agrees row by row; the SQL is a row comparison", async () => {
    const fake = new FakeAdapter({ points: await db.selectFrom("points").selectAll().execute() }, { models: [Point] });
    for (const [op, row, expected] of nullTable) {
      for (const executor of [adapter, fake]) {
        const ids = (await Point.on(executor).where((p) => Condition.composite(p.a, p.b)[op](row)).all())
          .map((p) => p.id)
          .sort();
        const label = executor === fake ? "fake" : "sql";
        expect([op, row, label, ids]).toEqual([op, row, label, expected]);
      }
    }
    capturedSql.length = 0;
    await Point.on(capturing).where((p) => Condition.composite(p.a, p.b).gt([0, 5])).all();
    expect(capturedSql.join("\n")).toMatch(/\("a", "b"\) > \(\$1, \$2\)/);
    expect((await Point.on(adapter).where((p) => Condition.composite(p.a, p.b).in([[2, 0], [1, 2]])).all()).map((p) => p.id).sort()).toEqual([2, 3]);
  });

  test("a Temporal component binds its ISO text inside the row; not over an UNKNOWN row selects nothing, on both executors", async () => {
    class Stamp extends Model.define("Stamp", "stamps", {
      id: Column.Int32,
      at: Column.Nullable(Column.Instant),
    }).base() {}
    await sql`create table stamps (id integer primary key, at timestamptz)`.execute(db);
    await sql`insert into stamps (id, at) values
      (1, '2026-01-01T00:00:00Z'), (2, '2026-02-01T00:00:00Z'), (3, null)`.execute(db);
    const fake = new FakeAdapter({ stamps: await db.selectFrom("stamps").selectAll().execute() }, { models: [Stamp] });
    const bound = Temporal.Instant.from("2026-01-01T00:00:00Z");
    for (const executor of [adapter, fake]) {
      const on = Stamp.on(executor);
      expect((await on.where((s) => Condition.composite(s.at, s.id).gt([bound, 1])).all()).map((s) => s.id).sort()).toEqual([2]);
      expect((await on.where((s) => Condition.composite(s.at, s.id).gte([bound, 1])).all()).map((s) => s.id).sort()).toEqual([1, 2]);
      // row 3's null decides: UNKNOWN under the comparison and under its negation
      expect((await on.where((s) => Model.not(Condition.composite(s.at, s.id).gt([bound, 1]))).all()).map((s) => s.id).sort()).toEqual([1]);
    }
    capturedSql.length = 0;
    await Stamp.on(capturing).where((s) => Condition.composite(s.at, s.id).gt([bound, 1])).all();
    expect(capturedSql.join("\n")).toMatch(/\("at", "id"\) > \(\$1, \$2\)/);
  });

  test("a scalar component compiles as a subquery inside the row, agreeing with the matcher", async () => {
    const fake = new FakeAdapter(seed(), { models: [PaymentMethod, Charge] });
    await resetTables();
    const sqlIds = (await PaymentMethod.on(adapter).where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1])).all())
      .map((pm) => pm.id)
      .sort();
    const fakeIds = (await PaymentMethod.on(fake).where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1])).all())
      .map((pm) => pm.id)
      .sort();
    expect(sqlIds).toEqual(fakeIds);
    capturedSql.length = 0;
    await PaymentMethod.on(capturing).where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1])).all();
    expect(capturedSql.join("\n")).toMatch(/\(\(select count\(\*\)[\s\S]*\), "id"\) > \(\$1, \$2\)/);
  });
});

describe("json columns", () => {
  const InstantText = Schema.String.pipe(
    Schema.decodeTo(Schema.instanceOf(Temporal.Instant), {
      decode: SchemaGetter.transform((text: string) => Temporal.Instant.from(text)),
      encode: SchemaGetter.transform((instant: Temporal.Instant) => instant.toString()),
    }),
  );
  class Doc extends Model.define("Doc", "docs", {
    id: Column.Int32,
    data: Column.Json(
      Schema.Struct({ tags: Schema.Array(Schema.String), weight: Schema.optional(Schema.Number) }),
    ),
    blob: Column.Nullable(Column.Json(Schema.Json)).pipe(Column.jsonNullAsNull),
    label: Column.Json(Schema.String),
    settings: Column.Nullable(Column.Json(Schema.Struct({ at: InstantText }))),
  }).base() {}

  afterEach(async () => {
    await db.deleteFrom("docs").execute();
  });

  const insert = async (rows: readonly { [column: string]: unknown }[]) => {
    for (const row of rows) await db.insertInto("docs").values(row).execute();
  };

  test("round trip: text parsers hand canonical text back and the column decodes it", async () => {
    await insert([
      {
        id: 1,
        data: '{"weight": 1, "tags": ["a"]}',
        blob: null,
        label: '"hello"',
        settings: '{"at": "2026-01-01T00:00:00Z"}',
      },
    ]);
    const doc = (await Doc.on(adapter).find(1))!;
    expect(doc.data).toEqual({ tags: ["a"], weight: 1 });
    expect(doc.blob).toBeNull();
    expect(doc.label).toBe("hello");
    expect(doc.settings!.at.toString()).toBe("2026-01-01T00:00:00Z");
  });

  test("equality binds canonical text and jsonb compares by value", async () => {
    await insert([
      { id: 1, data: '{"weight": 1, "tags": ["a"]}', label: '"x"' },
      { id: 2, data: '{"tags": ["a"], "weight": 1}', label: '"y"' },
      { id: 3, data: '{"tags": ["b"]}', label: '"x"' },
    ]);
    const same = await Doc.on(adapter)
      .where((d) => d.data.eq({ weight: 1, tags: ["a"] }))
      .all();
    expect(same.map((d) => d.id)).toEqual([1, 2]);
    // a top-level json string: the ambiguity case, bound as "\"x\""
    const xs = await Doc.on(adapter)
      .where((d) => d.label.eq("x"))
      .all();
    expect(xs.map((d) => d.id)).toEqual([1, 3]);
    const some = await Doc.on(adapter)
      .where((d) => d.data.in([{ tags: ["b"] }, { tags: ["zzz"] }]))
      .all();
    expect(some.map((d) => d.id)).toEqual([3]);
    expect((await Doc.on(adapter).where({ data: { tags: ["b"] } }).all()).map((d) => d.id)).toEqual(
      [3],
    );
  });

  test("updateAll writes canonical text and the row reads back equal", async () => {
    await insert([{ id: 1, data: '{"tags": []}', label: '"x"' }]);
    await Doc.on(adapter).where({ id: 1 }).updateAll({ blob: { z: 1, y: [2, { b: null }] } });
    const doc = (await Doc.on(adapter).find(1))!;
    expect(doc.blob).toEqual({ y: [2, { b: null }], z: 1 });
    const raw = await sql<{ blob: string }>`select blob::text as blob from docs where id = 1`.execute(
      db,
    );
    expect(JSON.parse(raw.rows[0]!.blob)).toEqual({ y: [2, { b: null }], z: 1 });
  });

  test("groups bucket by value across key order", async () => {
    await insert([
      { id: 1, data: '{"weight": 1, "tags": ["a"]}', label: '"x"' },
      { id: 2, data: '{"tags": ["a"], "weight": 1}', label: '"x"' },
      { id: 3, data: '{"tags": ["b"]}', label: '"x"' },
    ]);
    const groups = await Doc.on(adapter)
      .groupBy((d) => d.data)
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect([...groups.values()].map((v) => v.n).sort()).toEqual([1, 2]);
    expect(groups.get({ tags: ["a"], weight: 1 })).toEqual({ n: 2 });
  });

  test("a struct's temporal field matches by ISO text on both executors", async () => {
    await insert([
      { id: 1, data: '{"tags": []}', label: '"x"', settings: '{"at": "2026-01-01T00:00:00Z"}' },
      { id: 2, data: '{"tags": []}', label: '"x"', settings: null },
    ]);
    const rows = await Doc.on(adapter)
      .where((d) => d.settings.eq({ at: Temporal.Instant.from("2026-01-01T00:00:00+00:00") }))
      .all();
    expect(rows.map((d) => d.id)).toEqual([1]);
  });

  test("at filters and orders by a path on both executors, nulls placed by the flag", async () => {
    await insert([
      {
        id: 1,
        data: '{"tags":["a","b"],"weight":3}',
        label: '"x"',
        settings: '{"at":"2026-01-01T00:00:00Z"}',
      },
      { id: 2, data: '{"tags":["c"],"weight":1}', label: '"y"', settings: '{"at":"2026-02-01T00:00:00Z"}' },
      { id: 3, data: '{"tags":[]}', label: '"x"', settings: null },
    ]);
    const fake = new FakeAdapter(
      { docs: await db.selectFrom("docs").selectAll().execute() },
      { models: [Doc] },
    );
    for (const executor of [adapter, fake]) {
      const ids = async (relation: { all(): PromiseLike<readonly { id: number }[]> }) =>
        (await relation.all()).map((d) => d.id);
      expect(await ids(Doc.on(executor).where((d) => d.data.at((f) => f.weight).gt(2)))).toEqual([1]);
      expect(await ids(Doc.on(executor).where((d) => d.data.at((f) => f.tags[-1]).eq("b")))).toEqual([1]);
      expect(await ids(Doc.on(executor).where((d) => (d.data as any).at((f: any) => f.tags["0"]).eq("c")))).toEqual([2]);
      expect(await ids(Doc.on(executor).where((d) => d.data.at((f) => f.weight).isNull()))).toEqual([3]);
      // the codec field compares as its encoded text; the stored texts are
      // canonical UTC, so text order is instant order here
      expect(
        await ids(
          Doc.on(executor).where((d) =>
            d.settings.at((f) => f.at).gt(Temporal.Instant.from("2026-01-15T00:00:00Z")),
          ),
        ),
      ).toEqual([2]);
      expect(
        await ids(Doc.on(executor).order((d) => d.data.at((f) => f.weight)).order((d) => d.id)),
      ).toEqual([2, 1, 3]);
      expect(
        await ids(
          Doc.on(executor)
            .order((d) => d.data.at((f) => f.weight), "desc", { nulls: "first" })
            .order((d) => d.id),
        ),
      ).toEqual([3, 1, 2]);
      expect(await ids(Doc.on(executor).where((d) => d.blob.at((f) => f.k).eq("1")))).toEqual([]);
    }
  });

  test("at through a singular path pushes the leaf inside the scalar subquery, agreeing with the matcher", async () => {
    class Holder extends Model.define("Holder", "holders", { id: Column.Int32, docId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => Doc))) })
      .associations(
        (Base) =>
          class extends Base {
            doc = Association.belongsTo(Doc, { foreignKey: () => this.docId });
          },
      )
      .base() {}
    await sql`create table if not exists holders (id integer primary key, doc_id integer)`.execute(db);
    await db.deleteFrom("holders").execute();
    await insert([
      { id: 1, data: '{"tags":["a"],"weight":3}', label: '"x"' },
      { id: 2, data: '{"tags":["c"],"weight":1}', label: '"y"' },
      { id: 3, data: '{"tags":[]}', label: '"x"' },
    ]);
    for (const row of [{ id: 1, doc_id: 1 }, { id: 2, doc_id: 2 }, { id: 3, doc_id: 3 }, { id: 4, doc_id: null }])
      await db.insertInto("holders").values(row).execute();
    const fake = new FakeAdapter(
      {
        docs: await db.selectFrom("docs").selectAll().execute(),
        holders: await db.selectFrom("holders").selectAll().execute(),
      },
      { models: [Doc, Holder] },
    );
    for (const executor of [adapter, fake]) {
      const ids = async (relation: { all(): PromiseLike<readonly { id: number }[]> }) =>
        (await relation.all()).map((h) => h.id);
      expect(await ids(Holder.on(executor).where((h) => h.doc.data.at((f) => f.weight).gt(2)))).toEqual([1]);
      expect(await ids(Holder.on(executor).where((h) => h.doc.data.at((f) => f.weight).isNull()))).toEqual([3, 4]);
      expect(
        await ids(Holder.on(executor).order((h) => h.doc.data.at((f) => f.weight), "desc", { nulls: "last" }).order((h) => h.id)),
      ).toEqual([1, 2, 3, 4]);
      expect(
        await ids(Holder.on(executor).where((h) => Condition.composite(h.doc.data.at((f) => f.weight), h.id).gte([1, 2]))),
      ).toEqual([1, 2]);
    }
    capturedSql.length = 0;
    await Holder.on(capturing).where((h) => h.doc.data.at((f) => f.weight).gt(2)).all();
    // the path read sits inside the correlated scalar select, cast to the leaf's kind
    expect(capturedSql.join("\n")).toContain(
      'where (select ("data" #>> array[$1]::text[])::double precision as "value" from "docs" where "id" = "holders"."doc_id") > $2',
    );
  });

  test("a numeric string reads as the number; text the cast cannot read raises on Postgres and is UNKNOWN in the matcher", async () => {
    await insert([
      { id: 1, data: '{"tags":[]}', label: '"x"', blob: '{"w":"3"}' },
      { id: 2, data: '{"tags":[]}', label: '"x"', blob: '{"w":"abc"}' },
    ]);
    const weight = (executor: typeof adapter | FakeAdapter) =>
      Doc.on(executor).where((d) => Json.at.output(Column.Int32)(d.blob, { path: ["w"] }).gte(3));
    expect((await weight(adapter).where({ id: 1 }).all()).map((d) => d.id)).toEqual([1]);
    await expect(weight(adapter).all()).rejects.toThrow(/invalid input syntax/);
    const fake = new FakeAdapter(
      { docs: await db.selectFrom("docs").selectAll().execute() },
      { models: [Doc] },
    );
    expect((await weight(fake).all()).map((d) => d.id)).toEqual([1]);
  });

  test("number spellings and numeric order read the same on both executors", async () => {
    await insert([
      { id: 1, data: '{"tags":[]}', label: '"x"', blob: '{"n":1.0,"p":"10"}' },
      { id: 2, data: '{"tags":[]}', label: '"x"', blob: '{"n":1e2,"p":"9"}' },
      { id: 3, data: '{"tags":[]}', label: '"x"', blob: '{"n":1.50,"p":9.50}' },
      { id: 4, data: '{"tags":[]}', label: '"x"', blob: '{"n":1e-2,"p":"-1"}' },
      { id: 5, data: '{"tags":[]}', label: '"x"', blob: '{"n":-0,"p":"1e1"}' },
      { id: 6, data: '{"tags":[]}', label: '"x"', blob: '{"n":12345678901234567890}' },
    ]);
    const fake = new FakeAdapter(
      { docs: await db.selectFrom("docs").selectAll().execute() },
      { models: [Doc] },
    );
    const read = async (executor: typeof adapter | FakeAdapter, text: string) =>
      (await Doc.on(executor).where((d) => d.blob.at((f) => f.n).eq(text)).all()).map(
        (d) => d.id,
      );
    for (const text of ["1.0", "1", "100", "1.50", "1.5", "0.01", "0", "-0", "12345678901234567890"])
      expect({ text, ids: await read(fake, text) }).toEqual({ text, ids: await read(adapter, text) });
    const order = async (executor: typeof adapter | FakeAdapter) =>
      (
        await Doc.on(executor)
          .where((d) => Json.at.output(Column.Numeric())(d.blob, { path: ["p"] }).isNotNull())
          .order((d) => Json.at.output(Column.Numeric())(d.blob, { path: ["p"] }))
          .all()
      ).map((d) => d.id);
    expect(await order(fake)).toEqual(await order(adapter));
    expect(await order(adapter)).toEqual([4, 2, 3, 1, 5]);
  });

  test("dropping the default set refuses at by name at statement entry", async () => {
    await insert([{ id: 1, data: '{"tags":[],"weight":3}', label: '"x"' }]);
    const bare = new KyselyAdapter(db, { dialect: "postgres", plugins: () => [] });
    await expect(Doc.on(bare).where((d) => d.data.at((f) => f.weight).gt(1)).all()).rejects.toThrow(
      /no binding mounted for the derivation "orm\.json\.at"/,
    );
  });

  test("contains and has agree with the matcher on the quirk table, row by row", async () => {
    await insert([
      { id: 1, data: '{"tags":["a","b"],"weight":1}', label: '"x"', blob: '{"a":1,"b":{"c":2,"d":3}}' },
      { id: 2, data: '{"tags":[]}', label: '"y"', blob: "[1,2,[1,3]]" },
      { id: 3, data: '{"tags":["c"]}', label: '"x"', blob: '{"a":[1,2]}' },
      { id: 4, data: '{"tags":[]}', label: '"a"', blob: "1" },
      { id: 5, data: '{"tags":[]}', label: '"b"', blob: '["a","b"]' },
      { id: 6, data: '{"tags":[]}', label: '"c"', blob: null },
    ]);
    const fake = new FakeAdapter(
      { docs: await db.selectFrom("docs").selectAll().execute() },
      { models: [Doc] },
    );
    const ids = async (relation: { all(): PromiseLike<readonly { id: number }[]> }) =>
      (await relation.all()).map((d) => d.id);
    const needles: readonly unknown[] = [
      { b: { c: 2 } }, {}, { a: "1" }, { a: 1.0 }, [3, 1], [1, 1], [], [[1, 3]], [1, 3], [[1]], 1, "b", { a: 1 }, [1],
    ];
    for (const needle of needles) {
      const sqlIds = await ids(Doc.on(adapter).where((d) => d.blob.contains(needle as any)).order((d) => d.id));
      const fakeIds = await ids(Doc.on(fake).where((d) => d.blob.contains(needle as any)).order((d) => d.id));
      expect({ needle, fakeIds }).toEqual({ needle, fakeIds: sqlIds });
    }
    for (const key of ["a", "b", "c", "1", "tags"]) {
      const sqlIds = await ids(Doc.on(adapter).where((d) => d.blob.has(key)).order((d) => d.id));
      const fakeIds = await ids(Doc.on(fake).where((d) => d.blob.has(key)).order((d) => d.id));
      expect({ key, fakeIds }).toEqual({ key, fakeIds: sqlIds });
      const sqlLabel = await ids(Doc.on(adapter).where((d) => d.label.has(key)).order((d) => d.id));
      const fakeLabel = await ids(Doc.on(fake).where((d) => d.label.has(key)).order((d) => d.id));
      expect({ key, fakeLabel }).toEqual({ key, fakeLabel: sqlLabel });
    }
    // The headline quirks, pinned by value so a wrong table fails loudly:
    expect((await ids(Doc.on(adapter).where((d) => d.blob.contains(1)))).sort()).toEqual([2, 4]);
    expect(await ids(Doc.on(adapter).where((d) => d.blob.contains({ a: 1 })))).toEqual([1]);
    expect(await ids(Doc.on(adapter).where((d) => d.blob.contains([[1, 3]])))).toEqual([2]);
    expect(await ids(Doc.on(adapter).where((d) => d.blob.contains([1, 3])))).toEqual([]);
    expect(await ids(Doc.on(adapter).where((d) => d.label.has("a")))).toEqual([4]);
    expect(await ids(Doc.on(adapter).where((d) => d.data.contains({ tags: ["b"] })))).toEqual([1]);
    expect(await ids(Doc.on(adapter).where((d) => d.data.has("weight")))).toEqual([1]);
  });

  test("contains and has qualify their column, so composed filters survive a join and an alias", async () => {
    await insert([
      { id: 1, data: '{"tags":["a","b"]}', label: '"x"' },
      { id: 2, data: '{"tags":["c"]}', label: '"y"' },
    ]);
    // `data` exists on both sides of the self-join: unqualified it is ambiguous
    const joined = await db
      .selectFrom("docs")
      .innerJoin("docs as other", "other.id", "docs.id")
      .where(adapter.filter(Doc.where((d) => d.data.contains({ tags: ["b"] }))))
      .where(adapter.filter(Doc.where((d) => d.data.has("tags"))))
      .select("docs.id")
      .execute();
    expect(joined.map((r: any) => r.id)).toEqual([1]);
    const aliased = await db
      .selectFrom("docs as d")
      .where(adapter.filter(Doc.where((d) => d.data.contains({ tags: ["c"] })), "d"))
      .where(adapter.filter(Doc.where((d) => d.label.has("y")), "d"))
      .select("d.id")
      .execute();
    expect(aliased.map((r: any) => r.id)).toEqual([2]);
  });

  test("dropping the default set refuses contains and has by name", async () => {
    await insert([{ id: 1, data: '{"tags":[]}', label: '"x"' }]);
    const bare = new KyselyAdapter(db, { dialect: "postgres", plugins: () => [] });
    await expect(Doc.on(bare).where((d) => d.data.contains({})).all()).rejects.toThrow(
      /"orm\.json\.contains"/,
    );
    await expect(Doc.on(bare).where((d) => d.data.has("tags")).all()).rejects.toThrow(
      /"orm\.json\.has"/,
    );
  });

  test("a stored json null reads as null under jsonNullAsNull and is refused otherwise", async () => {
    await insert([{ id: 1, data: '{"tags": []}', label: '"x"', blob: "null" }]);
    expect((await Doc.on(adapter).find(1))!.blob).toBeNull();
    await db.updateTable("docs").set({ label: "null" }).where("id", "=", 1).execute();
    await expect(Doc.on(adapter).find(1)).rejects.toThrow(/stored top-level json null/);
  });
});

describe("the annotation arm on kysely", () => {
  const chargesCount: Query.StatementOperand = {
    scalar: {
      model: "Charge",
      table: "charges",
      select: { agg: "count", kind: "int64" },
      conditions: [
        {
          operand: { column: "payment_method_id" },
          op: "eq",
          outerColumn: "id",
          outerTable: "payment_methods",
        },
      ],
    },
  };

  test("root entries are selected beside the row under $a:<index>", async () => {
    capturedSql.length = 0;
    const rows = await capturing.select({
      type: "select",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [],
      order: [{ operand: { column: "id" }, direction: "asc" }],
      includes: [],
      annotations: { entries: [{ column: "charges_count" }, chargesCount] },
    });
    expect(rows.map((row) => [row["id"], row["$a:0"], Number(row["$a:1"])])).toEqual([
      [1, 10, 2],
      [2, 0, 0],
      [3, 2, 1],
      [4, 7, 0],
    ]);
    expect(capturedSql[0]).toMatch(/as "\$a:0"/);
    expect(capturedSql[0]).toMatch(/as "\$a:1"/);
    expect(capturedSql).toHaveLength(1);
  });

  test("nested entries ride the include node's own fetch", async () => {
    // Through the execution seam: the include tree is lowered by the plugin
    // in the default set, never by the adapter method itself.
    const rows = await Statements.select(adapter, {
      type: "select",
      model: "User",
      table: "users",
      conditions: [{ operand: { column: "id" }, op: "eq", value: 1 }],
      order: [],
      includes: [
        {
          key: "paymentMethods",
          kind: "hasMany",
          model: "PaymentMethod",
          table: "payment_methods",
          foreignKey: "user_id",
          scope: null,
          conditions: [],
          children: [],
          annotations: { entries: [chargesCount] },
        },
      ],
    });
    const pms = (rows[0]!["paymentMethods"] as { [key: string]: unknown }[])
      .map((pm) => [pm["id"], Number(pm["$a:0"])])
      .sort((a, b) => (a[0] as number) - (b[0] as number));
    expect(pms).toEqual([
      [1, 2],
      [2, 0],
      [3, 1],
    ]);
  });
});

describe("annotations end to end", () => {
  test("root spec, verb sugar, nested spec, and a derived member", async () => {
    const bound = new KyselyAdapter(db, { dialect: "postgres", plugins: [twiceDerivations] });
    const pms = await PaymentMethod.on(bound)
      .includes(
        Preload.annotate(PaymentMethod, (pm) => ({
          n: pm.charges.count(),
          total: pm.charges.sum((c) => c.amount),
          doubled: twice(pm.chargesCount, { by: 2 }),
          owner: pm.user.email,
        })),
      )
      .annotate((pm) => ({ top: pm.charges.max((c) => c.amount) }))
      .order((pm) => pm.id)
      .all();
    expect(pms.map((pm) => [pm.id, pm.n, pm.total, pm.doubled, pm.owner, pm.top])).toEqual([
      [1, 2, 150, 20, "a@x.com", 100],
      [2, 0, null, 0, "a@x.com", null],
      [3, 1, 25, 4, "a@x.com", 25],
      [4, 0, null, 14, "b@x.com", null],
    ]);
    expect(pms[0]!.toJSON()).toMatchObject({ n: 2, total: 150, doubled: 20, owner: "a@x.com", top: 100 });

    const user = (await User.on(adapter)
      .includes({
        paymentMethods: [
          { charges: {} },
          Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
        ],
      })
      .find(1))!;
    expect(
      user.paymentMethods.map((pm) => [pm.id, pm.n, pm.charges.length]).sort((a, b) => a[0]! - b[0]!),
    ).toEqual([
      [1, 2, 2],
      [2, 0, 0],
      [3, 1, 1],
    ]);
  });

  test("one statement per level: the root carries its aliases inline", async () => {
    capturedSql.length = 0;
    await PaymentMethod.on(capturing)
      .annotate((pm) => ({ n: pm.charges.count() }))
      .includes({ charges: {} })
      .all();
    expect(capturedSql).toHaveLength(2);
    expect(capturedSql[0]).toMatch(/as "\$a:0"/);
  });

  test("the buckets form keys a derived value beside each row", async () => {
    const bound = new KyselyAdapter(db, { dialect: "postgres", plugins: [twiceDerivations] });
    const buckets = await Charge.on(bound).groupBy((c) => twice(c.amount, { by: 2 })).all();
    expect([...buckets.keys()].sort((a, b) => a! - b!)).toEqual([50, 100, 200]);
    expect(buckets.get(100)!.map((c) => c.id)).toEqual([2]);
  });
});

describe("lower-projection over kysely's shared belongsTo children", () => {
  test("a child object shared by several parents is annotated once", async () => {
    let evaluations = 0;
    const counted = Derivation.define("test.counted", Column.Int32)<Record<string, never>>((value) => {
      evaluations += 1;
      return value;
    }).output(Column.Int32);
    const lowered = new KyselyAdapter(db, { dialect: "postgres", plugins: [lowerProjection()] });
    const charges = await Charge.on(lowered)
      .includes({ paymentMethod: Preload.annotate(PaymentMethod, (pm) => ({ c: counted(pm.chargesCount) })) })
      .order((c) => c.id)
      .all();
    expect(charges.map((c) => c.paymentMethod!.c)).toEqual([10, 10, 2]);
    // charges 1 and 2 share payment method 1; the kysely adapter attaches
    // one object to both, so two distinct children evaluate twice, not three
    expect(evaluations).toBe(2);
  });
});

describe("SomeModel.include over a list on real SQL", () => {
  test("one statement for a list from one query; shared children; keepColumns keeps columns", async () => {
    const charges = await Charge.on(capturing).order((c) => c.id).all();
    capturedSql.length = 0;
    const loaded = await Charge.include(charges, { paymentMethod: { user: {} } });
    // the root statement, then one per include level
    expect(capturedSql.filter((statement) => /from "charges"/.test(statement))).toHaveLength(1);
    expect(loaded.map((charge) => [charge.id, charge.paymentMethod.id, charge.paymentMethod.user.email])).toEqual([
      [1, 1, "a@x.com"],
      [2, 1, "a@x.com"],
      [3, 3, "a@x.com"],
    ]);
    expect(loaded[0]!.paymentMethod).toBe(loaded[1]!.paymentMethod);
    const admins = await User.on(adapter).admins().all();
    const kept = await User.include.keepColumns(admins, { paymentMethods: {} });
    expect(kept.map((user) => [user.role, user.paymentMethods.length])).toEqual([["admin", 3]]);
  });
});

describe("lower-includes on kysely", () => {
  test("dropping the default set refuses an include tree by name", async () => {
    const bare = new KyselyAdapter(db, { dialect: "postgres", plugins: () => [] });
    await expect(User.on(bare).includes({ profile: {} }).all()).rejects.toThrow(
      /@pretty-good\/orm\/plugins\/lower-includes/,
    );
  });

  test("the aggregate nodes of one level share one statement", async () => {
    // Adapter-local: the count is this adapter's plan, not the contract.
    capturedSql.length = 0;
    const users = await User.on(capturing)
      .includes({
        paymentMethods: Preload.aggregate(PaymentMethod, (p) => [p.count(), p.cards().count()]),
      })
      .order((u) => u.id)
      .all();
    expect(users.map((u) => [u.paymentMethods.count(), u.paymentMethods.cards().count()])).toEqual([
      [3, 2],
      [1, 0],
    ]);
    expect(capturedSql).toHaveLength(2);
    expect(capturedSql[1]).toMatch(/as "\$p:1"/);
    expect(capturedSql[1]).toMatch(/as "\$p:2"/);
  });

  test("an inner decode failure survives a promise-style outer plugin on kysely", async () => {
    // lower-includes raises DecodeFailed inside the stack for a delimited
    // ref it cannot read; a consumer plugin that awaits `next` rethrows it
    // as a rejection. Without `Execute.lift` passing the stack's own
    // failures through, classifySqlError would wrap it into an SqlError.
    class DriftOwner extends Model.define("DriftOwner", "drift_owners", {
      id: Column.Int32,
      name: Column.String,
    }).base() {}
    class DriftSticker extends Model.define("DriftSticker", "drift_stickers", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [DriftOwner])),
      label: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([DriftOwner]);
          },
      )
      .base() {}
    await sql`create table drift_owners (id integer primary key, name text not null)`.execute(db);
    await sql`create table drift_stickers (id integer primary key, subject_ref text, label text not null)`.execute(db);
    try {
      await db.insertInto("drift_stickers").values({ id: 9, subject_ref: "garbage", label: "x" }).execute();
      const awaiting: Adapter.Plugin = {
        name: "test.awaiting",
        execute: Adapter.middleware(async (request, next) => await next(request)),
      };
      const observed = new KyselyAdapter(db, { dialect: "postgres", plugins: [awaiting] });
      await expect(DriftSticker.on(observed).includes({ subject: {} }).find(9)).rejects.toMatchObject({
        _tag: "DecodeFailed",
        model: "DriftSticker",
        cause: { _tag: "MalformedPolymorphicRef", layout: "delimited", value: "garbage" },
      });
    } finally {
      await sql`drop table drift_stickers`.execute(db);
      await sql`drop table drift_owners`.execute(db);
    }
  });

  test("child statements are first-class: an outer plugin observes every round trip", async () => {
    const tables: string[] = [];
    const observed = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [
        {
          name: "test.observer",
          execute: Adapter.middleware((request, next) => {
            if (request.kind === "select") tables.push(request.query.table);
            return next(request);
          }),
        },
      ],
    });
    await User.on(observed).includes({ paymentMethods: { charges: {} } }).all();
    expect(tables).toEqual(["users", "payment_methods", "charges"]);
  });
});

// The write statements on real SQL (writes.md §10): RETURNING on insert
// and update, ON CONFLICT by the declared target, a unique violation as
// the adapter's reason, and the MySQL emulation pinned at the statement
// level (no MySQL runs here: the emulated statements are plain SQL that
// PGlite executes, and the captured text shows what was emitted).
describe("write statements on real SQL", () => {
  type Extra = Partial<Omit<Query.Insert, "type" | "model" | "table" | "rows">>;
  const targets = <E extends Extra>(rows: Query.Insert["rows"], extra: E = {} as E): Query.Insert & E => ({
    type: "insert",
    model: "WriteTarget",
    table: "write_targets",
    rows,
    ...extra,
  });
  const byId = (id: number): Query.Condition => ({ operand: { column: "id" }, op: "eq", value: id });

  beforeAll(async () => {
    await sql`create table write_targets (
      id serial primary key,
      code text not null unique,
      name text not null
    )`.execute(db);
  });
  afterEach(async () => {
    await db.deleteFrom("write_targets").execute();
  });

  test("insert returning hands back the rows the database holds, serial ids included", async () => {
    const rows = await Statements.insert(
      adapter,
      targets([{ code: "a", name: "A" }, { code: "b", name: "B" }], { returning: true as const }),
    );
    expect(rows.map((row) => row["code"])).toEqual(["a", "b"]);
    expect(rows.every((row) => typeof row["id"] === "number")).toBe(true);
    expect(await Statements.insert(adapter, targets([{ code: "c", name: "C" }]))).toBe(1);
  });

  test("update returning hands back the updated rows; without it, the count", async () => {
    await Statements.insert(adapter, targets([{ id: 1, code: "a", name: "A" }, { id: 2, code: "b", name: "B" }]));
    const rows = await Statements.update(adapter, {
      type: "update",
      model: "WriteTarget",
      table: "write_targets",
      conditions: [byId(1)],
      changes: { name: "A2" },
      returning: true as const,
    });
    expect(rows).toEqual([{ id: 1, code: "a", name: "A2" }]);
    expect(
      await Statements.update(adapter, {
        type: "update",
        model: "WriteTarget",
        table: "write_targets",
        conditions: [],
        changes: { name: "same" },
      }),
    ).toBe(2);
  });

  test("on conflict: do nothing skips, do update writes the listed columns from the new row", async () => {
    await Statements.insert(adapter, targets([{ id: 1, code: "a", name: "A" }]));
    expect(
      await Statements.insert(
        adapter,
        targets([{ code: "a", name: "dup" }, { code: "b", name: "B" }], {
          onConflict: { target: ["code"], action: "nothing" },
        }),
      ),
    ).toBe(1);
    const updated = await Statements.insert(
      adapter,
      targets([{ code: "a", name: "A2" }], {
        returning: true as const,
        onConflict: { target: ["code"], action: { update: ["name"] } },
      }),
    );
    expect(updated).toEqual([{ id: 1, code: "a", name: "A2" }]);
  });

  test("a unique violation surfaces as the adapter's UniqueViolation reason", async () => {
    await Statements.insert(adapter, targets([{ code: "a", name: "A" }]));
    await expect(Statements.insert(adapter, targets([{ code: "a", name: "again" }]))).rejects.toMatchObject({
      _tag: "SqlError",
      reason: { _tag: "UniqueViolation" },
    });
  });

  describe("the verbs on a unique index", () => {
    class WriteTarget extends Model.define("WriteTarget", "write_targets", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      code: Column.String,
      name: Column.String,
    }).base() {}

    test("upsert inserts, then updates by the declared target", async () => {
      const created = await WriteTarget.on(adapter).upsert({ code: "a", name: "A" }, { conflict: (c) => [c.code] });
      expect(typeof created.id).toBe("number");
      const updated = await WriteTarget.on(adapter).upsert({ code: "a", name: "A2" }, { conflict: (c) => [c.code] });
      expect(updated.id).toBe(created.id);
      expect(updated.name).toBe("A2");
      expect(await WriteTarget.on(adapter).count()).toBe(1);
    });

    test("findOrCreateBy finds, creates, and concurrent calls settle on one row", async () => {
      const first = await WriteTarget.on(adapter).findOrCreateBy({ code: "k" }, { name: "K" });
      const again = await WriteTarget.on(adapter).findOrCreateBy({ code: "k" }, { name: "other" });
      expect(again.id).toBe(first.id);
      expect(again.name).toBe("K");
      const racers = await Promise.all(
        [1, 2, 3].map((n) => WriteTarget.on(adapter).findOrCreateBy({ code: "race" }, { name: `r${n}` })),
      );
      expect(new Set(racers.map((row) => row.id)).size).toBe(1);
      expect(await WriteTarget.on(adapter).where({ code: "race" }).count()).toBe(1);
    });
  });

  describe("a nested create end to end", () => {
    class NestParent extends Model.define("NestParent", "nest_parents", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            children = Association.hasMany(NestChild, { inverse: (n) => n.parent });
          },
      )
      .base() {}
    class NestChild extends Model.define("NestChild", "nest_children", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      parentId: Column.Int32.pipe(Column.foreignKey(() => NestParent)),
      code: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            // the inverse names the key column the parent's hasMany injects
            // (`parentId`, not the owner-name convention `nestParentId`)
            parent = Association.belongsTo(NestParent);
          },
      )
      .base() {}
    beforeAll(async () => {
      await sql`create table nest_parents (id serial primary key, name text not null)`.execute(db);
      await sql`create table nest_children (
        id serial primary key,
        parent_id integer not null references nest_parents(id),
        code text not null unique
      )`.execute(db);
    });

    test("the parent, then the children with the key injected, loaded on the way back", async () => {
      const parent = await NestParent.on(adapter).create({ name: "p", children: [{ code: "a" }, { code: "b" }] });
      expect(parent.children.map((child) => [child.parentId, child.code])).toEqual([
        [parent.id, "a"],
        [parent.id, "b"],
      ]);
      expect(await NestChild.on(adapter).where({ parentId: parent.id }).count()).toBe(2);
    });

    test("a child failing on its unique index rolls the parent back", async () => {
      const before = await NestParent.on(adapter).count();
      await expect(NestParent.on(adapter).create({ name: "dup", children: [{ code: "x" }, { code: "x" }] })).rejects.toMatchObject({
        _tag: "SqlError",
        reason: { _tag: "UniqueViolation" },
      });
      expect(await NestParent.on(adapter).count()).toBe(before);
    });
  });

  describe("the MySQL emulation, at the statement level", () => {
    const captured: string[] = [];
    let mysql: KyselyAdapter<any, "mysql">;
    beforeAll(() => {
      mysql = new KyselyAdapter(
        new Kysely({ dialect: capturingDialect(pgliteDialect(client), captured) }),
        // the collation is stated, so the adapter sends no statement to read it
        { dialect: "mysql", collation: "utf8mb4_0900_ai_ci" },
      );
    });

    test("insert returning is one insert per row and a select by the row's id, never RETURNING", async () => {
      captured.length = 0;
      const rows = await Statements.insert(
        mysql,
        targets([{ id: 7, code: "a", name: "A" }, { id: 8, code: "b", name: "B" }], { returning: true as const }),
      );
      expect(rows.map((row) => row["id"])).toEqual([7, 8]);
      expect(captured.filter((text) => /^insert/i.test(text))).toHaveLength(2);
      expect(captured.filter((text) => /^select/i.test(text))).toHaveLength(2);
      expect(captured.join("\n")).not.toMatch(/returning/i);
    });

    test("update returning is the update then a select by the id arm, and refuses without one", async () => {
      await Statements.insert(mysql, targets([{ id: 7, code: "a", name: "A" }]));
      captured.length = 0;
      const rows = await Statements.update(mysql, {
        type: "update",
        model: "WriteTarget",
        table: "write_targets",
        conditions: [byId(7), { operand: { column: "name" }, op: "eq", value: "A" }],
        changes: { name: "A2" },
        returning: true as const,
      });
      expect(rows).toEqual([{ id: 7, code: "a", name: "A2" }]);
      expect(captured.map((text) => text.split(" ")[0]!.toLowerCase())).toEqual(["update", "select"]);
      expect(captured[1]).toMatch(/where "id" = /);
      await expect(
        Statements.update(mysql, {
          type: "update",
          model: "WriteTarget",
          table: "write_targets",
          conditions: [{ operand: { column: "name" }, op: "eq", value: "A2" }],
          changes: { name: "A3" },
          returning: true as const,
        }),
      ).rejects.toThrow(/id/);
    });

    test("update returning hands back no row when the update matched none, like RETURNING does", async () => {
      await Statements.insert(mysql, targets([{ id: 7, code: "a", name: "A" }]));
      const rows = await Statements.update(mysql, {
        type: "update",
        model: "WriteTarget",
        table: "write_targets",
        // the lock-version shape: the id arm matches, the version arm does not
        conditions: [byId(7), { operand: { column: "name" }, op: "eq", value: "stale" }],
        changes: { name: "A2" },
        returning: true as const,
      });
      expect(rows).toEqual([]);
    });

    test("do nothing with returning never points LAST_INSERT_ID at the existing row", async () => {
      captured.length = 0;
      await Statements.insert(
        mysql,
        targets([{ code: "a", name: "A" }], { returning: true as const, onConflict: { action: "nothing" } }),
      ).then(
        () => {},
        () => {},
      );
      expect(captured.at(-1)).toMatch(/on duplicate key update "id" = "id"/i);
      expect(captured.at(-1)).not.toMatch(/last_insert_id/i);
    });

    test("conflicts lower to ON DUPLICATE KEY UPDATE, the no-op form for do nothing, never INSERT IGNORE", async () => {
      captured.length = 0;
      // PGlite cannot run MySQL's clause; the emitted text is the pin
      await Statements.insert(
        mysql,
        targets([{ code: "a", name: "A" }], { onConflict: { action: "nothing" } }),
      ).then(
        () => {},
        () => {},
      );
      expect(captured.at(-1)).toMatch(/on duplicate key update "id" = "id"/i);
      expect(captured.at(-1)).not.toMatch(/ignore/i);
      captured.length = 0;
      await Statements.insert(
        mysql,
        targets([{ code: "a", name: "A" }], { onConflict: { action: { update: ["name"] } } }),
      ).then(
        () => {},
        () => {},
      );
      expect(captured.at(-1)).toMatch(/on duplicate key update "name" = values\("name"\)/i);
    });
  });
});

// A hasOne whose target is a relation (has-one-relation-target.md), on real SQL:
// every form runs through the kysely adapter and through the in-memory
// adapter over the same rows, and must select the same rows. The emitted
// SQL is pinned once per form.
describe("a hasOne whose target is a relation", () => {
  let fake: FakeAdapter;
  const rows = async (table: string) => (await db.selectFrom(table).selectAll().execute()) as { [column: string]: unknown }[];

  beforeAll(async () => {
    await sql`create table companies (id integer primary key, name text not null)`.execute(db);
    await sql`create table branches (
      id integer primary key,
      company_id integer not null references companies(id),
      city text not null,
      opened integer not null
    )`.execute(db);
    await sql`create table rooms (
      id integer primary key,
      branch_id integer not null references branches(id),
      seats integer not null
    )`.execute(db);
    await sql`create table templates (id integer primary key, name text not null)`.execute(db);
    await sql`create table versions (
      id integer primary key,
      template_id integer not null references templates(id),
      body text not null,
      rank integer,
      saved_at timestamptz,
      created_at timestamptz not null
    )`.execute(db);
    await sql`create table remarks (
      id integer primary key,
      version_id integer not null references versions(id),
      text text not null
    )`.execute(db);
    await sql`create table sheets (
      id integer primary key,
      template_id integer not null references templates(id),
      title text not null,
      kind text not null
    )`.execute(db);
    const seeded = pickSeed();
    for (const table of pickTables)
      for (const row of seeded[table]!) await db.insertInto(table).values(row).execute();
    const stored: { [table: string]: { [column: string]: unknown }[] } = {};
    for (const table of pickTables) stored[table] = await rows(table);
    fake = new FakeAdapter(stored, { models: pickModels });
  }, 60000);

  /** The same read on both executors. */
  const both = async <T>(read: (executor: Adapter) => PromiseLike<T>): Promise<T> => {
    const fromSql = await read(adapter);
    const fromMemory = await read(fake);
    expect(fromSql).toEqual(fromMemory);
    return fromSql;
  };
  const captured = async (read: (executor: Adapter) => PromiseLike<unknown>): Promise<string[]> => {
    capturedSql.length = 0;
    await read(capturing);
    return [...capturedSql];
  };

  test("preload: one lateral-join statement for every parent", async () => {
    const picked = await both(async (executor) =>
      (
        await Company.on(executor)
          .order((c) => c.id)
          .includes({ primaryBranch: {}, oldestBranch: { rooms: {} }, newestBranch: {} })
          .all()
      ).map((c) => [
        c.primaryBranch?.id ?? null,
        c.oldestBranch?.id ?? null,
        c.oldestBranch?.rooms.map((r) => r.id).sort() ?? null,
        c.newestBranch?.id ?? null,
      ]),
    );
    expect(picked).toEqual([
      [10, 11, [], 10],
      [20, 21, [5, 6, 7], 20],
      [null, null, null, null],
    ]);
    const statements = await captured((executor) => Company.on(executor).includes({ oldestBranch: {} }).all());
    expect(statements).toEqual([
      'select * from "companies"',
      'select "branches".* from (select "company_id" as "$key" from "branches" where 1 = 0 union all select $1 union all select $2 union all select $3) as "$groups" ' +
        'inner join lateral (select * from "branches" where "company_id" = "$groups"."$key" order by "opened" asc, "id" asc limit $4) as "branches" on 1 = 1',
    ]);
  });

  test("preload: scope, descending order, tie, nullable order column, explicit NULL placement, ad hoc where", async () => {
    const picked = await both(async (executor) =>
      (
        await Template.on(executor)
          .order((t) => t.id)
          .includes({
            draftVersion: { remarks: {} },
            firstDraft: {},
            lowestRanked: {},
            rankedNullsFirst: {},
            longest: {},
            plain: {},
            savedVersion: {},
          })
          .all()
      ).map((t) => [
        t.draftVersion?.id ?? null,
        t.draftVersion?.remarks.length ?? null,
        t.firstDraft?.id ?? null,
        t.lowestRanked?.id ?? null,
        t.rankedNullsFirst?.id ?? null,
        t.longest?.id ?? null,
        t.plain?.id ?? null,
        // a relation with no order: an ordinary hasOne over the saved rows
        t.savedVersion?.id ?? null,
      ]),
    );
    expect(picked).toEqual([
      [4, 2, 2, 1, 2, 4, 1, 1],
      [5, 1, 5, 5, 5, 5, null, null],
      [null, null, null, null, null, null, null, null],
      [null, null, null, 7, 7, null, null, 7],
    ]);
    const statements = await captured((executor) => Template.on(executor).includes({ longest: {} }).all());
    expect(statements[1]).toBe(
      'select "versions".* from (select "template_id" as "$key" from "versions" where 1 = 0 union all select $1 union all select $2 union all select $3 union all select $4) as "$groups" ' +
        'inner join lateral (select * from "versions" where "body" like $5 and "template_id" = "$groups"."$key" ' +
        'order by "rank" desc nulls last, "created_at" asc, "id" asc limit $6) as "versions" on 1 = 1',
    );
    // the numbering column never reaches the records
    const [template] = await Template.on(adapter).where({ id: 1 }).includes({ longest: {} }).all();
    expect(Object.keys(template!.longest!)).not.toContain("$first");
  });

  test("lazy load agrees with the preload on both executors", async () => {
    for (const executor of [adapter, fake]) {
      const loaded = await Template.on(executor).order((t) => t.id).includes({ draftVersion: {}, lowestRanked: {}, longest: {} }).all();
      const lazy = await Template.on(executor).order((t) => t.id).all();
      for (const [index, template] of lazy.entries()) {
        expect((await template.draftVersion)?.id).toBe(loaded[index]!.draftVersion?.id);
        expect((await template.lowestRanked)?.id).toBe(loaded[index]!.lowestRanked?.id);
        expect((await template.longest)?.id).toBe(loaded[index]!.longest?.id);
      }
    }
    const statements = await captured(async (executor) => {
      const template = (await Template.on(executor).where({ id: 1 }).first())!;
      return template.draftVersion;
    });
    expect(statements[1]).toBe(
      'select * from "versions" where ("template_id" = $1 and "saved_at" is null) order by "created_at" desc, "id" asc limit $2',
    );
  });

  test("where and order by a column of the picked row", async () => {
    const ids = (read: (executor: Adapter) => PromiseLike<readonly { readonly id: number }[]>) =>
      both(async (executor) => (await read(executor)).map((record) => record.id));
    expect(await ids((e) => Template.on(e).where((t) => t.draftVersion.body.eq("long b")).order((t) => t.id).all())).toEqual([1]);
    expect(await ids((e) => Template.on(e).where((t) => t.draftVersion.body.eq("short")).all())).toEqual([]);
    expect(await ids((e) => Template.on(e).where((t) => t.draftVersion.body.isNull()).order((t) => t.id).all())).toEqual([3, 4]);
    expect(await ids((e) => Template.on(e).where((t) => t.lowestRanked.rank.isNull()).order((t) => t.id).all())).toEqual([3, 4]);
    expect(await ids((e) => Company.on(e).where((c) => c.oldestBranch.city.eq("Tromso")).all())).toEqual([1]);
    expect(await ids((e) => Company.on(e).order((c) => c.newestBranch.opened, "desc", { nulls: "last" }).all())).toEqual([2, 1, 3]);
    expect(await ids((e) => Company.on(e).order((c) => c.oldestBranch.opened).order((c) => c.id).all())).toEqual([2, 1, 3]);
    const statements = await captured((executor) =>
      Template.on(executor).where((t) => t.draftVersion.body.eq("long b")).all(),
    );
    expect(statements).toEqual([
      'select * from "templates" where (select "body" as "value" from "versions" where ("template_id" = "templates"."id" and "saved_at" is null) ' +
        'order by "versions"."created_at" desc, "versions"."id" asc limit $1) = $2',
    ]);
  });

  test("annotate and pluck read the picked row", async () => {
    expect(
      await both(async (executor) =>
        (
          await Template.on(executor)
            .order((t) => t.id)
            .annotate((t) => ({ draftBody: t.draftVersion.body, lowest: t.lowestRanked.rank }))
            .all()
        ).map((t) => [t.draftBody, t.lowest]),
      ),
    ).toEqual([
      ["long b", 2],
      ["long d", 1],
      [null, null],
      [null, null],
    ]);
    expect(
      await both((executor) => Company.on(executor).order((c) => c.id).pluck((c) => c.primaryBranch.city)),
    ).toEqual(["Bergen", "Lima", null]);
  });

  test("some, none and every: existence of a candidate, and filters on the picked row", async () => {
    const ids = (build: (t: any) => unknown) =>
      both(async (executor) =>
        (await Template.on(executor).where(build as never).order((t) => t.id).all()).map((t) => t.id),
      );
    expect(await ids((t: any) => t.draftVersion.some())).toEqual([1, 2]);
    expect(await ids((t: any) => t.draftVersion.none())).toEqual([3, 4]);
    expect(await ids((t: any) => t.draftVersion.some((v: any) => v.rank.gte(5)))).toEqual([1]);
    expect(await ids((t: any) => t.draftVersion.some((v: any) => v.body.eq("short")))).toEqual([]);
    expect(await ids((t: any) => t.draftVersion.some(Version.scopes.ranked))).toEqual([1, 2]);
    expect(await ids((t: any) => t.draftVersion.none((v: any) => v.rank.gte(5)))).toEqual([2, 3, 4]);
    expect(await ids((t: any) => t.draftVersion.every((v: any) => v.rank.gte(5)))).toEqual([1, 3, 4]);
    // NULL data: version 2 (rank NULL) is template 1's first draft by id
    expect(await ids((t: any) => t.firstDraft.some((v: any) => v.rank.gte(0)))).toEqual([2]);
    expect(await ids((t: any) => t.firstDraft.none((v: any) => v.rank.gte(0)))).toEqual([1, 3, 4]);
    // a NULL rank is UNKNOWN, which never witnesses against `every`
    expect(await ids((t: any) => t.firstDraft.every((v: any) => v.rank.gte(0)))).toEqual([1, 2, 3, 4]);
    const statements = await captured((executor) =>
      Template.on(executor).where((t) => t.draftVersion.some((v) => v.rank.gte(5))).all(),
    );
    expect(statements).toEqual([
      'select * from "templates" where exists (select * from "versions" where ((select "id" as "value" from "versions" ' +
        'where ("template_id" = "templates"."id" and "saved_at" is null) order by "versions"."created_at" desc, "versions"."id" asc limit $1) = "versions"."id" and "rank" >= $2))',
    ]);
  });

  test("a correlated filter, an aggregate beneath the picked row, and the member reached through other members", async () => {
    expect(
      await both(async (executor) =>
        (
          await Company.on(executor)
            .where((c) => c.primaryBranch.some((b) => b.companyId.eq(c.id)))
            .order((c) => c.id)
            .all()
        ).map((c) => c.id),
      ),
    ).toEqual([1, 2]);
    const counts = (member: "primaryBranch" | "oldestBranch" | "newestBranch", floor: number) =>
      both(async (executor) =>
        (
          await Company.on(executor)
            .where((c) => c[member].rooms.count().gte(floor))
            .order((c) => c.id)
            .all()
        ).map((c) => c.id),
      );
    expect(await counts("primaryBranch", 2)).toEqual([1]);
    expect(await counts("oldestBranch", 2)).toEqual([2]);
    expect(await counts("oldestBranch", 0)).toEqual([1, 2, 3]);
    expect(
      await both(async (executor) =>
        (
          await Company.on(executor)
            .order((c) => c.id)
            .annotate((c) => ({ seats: c.oldestBranch.rooms.sum((r) => r.seats) }))
            .all()
        ).map((c) => c.seats),
      ),
    ).toEqual([null, 3, null]);
    expect(
      await both(async (executor) =>
        (
          await Remark.on(executor)
            .where((r) => r.version.template.draftVersion.body.eq("long b"))
            .order((r) => r.id)
            .all()
        ).map((r) => r.id),
      ),
    ).toEqual([1, 2, 3]);
    const statements = await captured((executor) =>
      Company.on(executor).where((c) => c.oldestBranch.rooms.count().gte(2)).all(),
    );
    expect(statements).toEqual([
      'select * from "companies" where (select count(*)::bigint as "value" from "rooms" where exists (select * from "branches" ' +
        'where ("id" = "rooms"."branch_id" and (select "id" as "value" from "branches" where "company_id" = "companies"."id" ' +
        'order by "branches"."opened" asc, "branches"."id" asc limit $1) = "branches"."id"))) >= $2',
    ]);
  });

  test("a target ordered by a column named like the subquery's own alias", async () => {
    class Device extends Model.define("PickDevice", "pick_devices", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            highest = Association.hasOne(Reading.order((r) => r.value, "desc"), { inverse: (r) => r.device });
          },
      )
      .base() {}
    class Reading extends Model.define("PickReading", "pick_readings", {
      id: Column.Int32,
      deviceId: Column.Int32.pipe(Column.foreignKey(() => Device)),
      value: Column.Int32,
      label: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            device = Association.belongsTo(Device);
          },
      )
      .base() {}
    await sql`create table pick_devices (id integer primary key)`.execute(db);
    await sql`create table pick_readings (
      id integer primary key, device_id integer not null, value integer not null, label text not null
    )`.execute(db);
    await sql`insert into pick_devices (id) values (1)`.execute(db);
    await sql`insert into pick_readings (id, device_id, value, label) values (1, 1, 3, 'z'), (2, 1, 9, 'a')`.execute(db);
    const memory = new FakeAdapter(
      { pick_devices: await rows("pick_devices"), pick_readings: await rows("pick_readings") },
      { models: [Device, Reading] },
    );
    for (const executor of [adapter, memory]) {
      const on = Device.on(executor);
      expect((await on.annotate((d) => ({ label: d.highest.label })).all()).map((d) => d.label)).toEqual(["a"]);
      expect((await on.where((d) => d.highest.label.eq("a")).all()).length).toBe(1);
      expect((await on.where((d) => d.highest.some((r) => r.label.eq("a"))).all()).length).toBe(1);
      expect((await on.includes({ highest: {} }).first())!.highest?.id).toBe(2);
    }
    capturedSql.length = 0;
    await Device.on(capturing).where((d) => d.highest.label.eq("a")).all();
    expect(capturedSql[0]).toContain('order by "pick_readings"."value" desc, "pick_readings"."id" asc limit');
  });

  test("a polymorphic inverse, declared by a trait: each host picks among its own rows", async () => {
    await sql`create table folders (id integer primary key, name text not null)`.execute(db);
    await sql`create table shelves (id integer primary key, name text not null)`.execute(db);
    await sql`create table memos (
      id integer primary key, subject_type text not null, subject_id integer not null,
      text text not null, starred boolean not null
    )`.execute(db);
    const seeded = memoSeed();
    for (const table of memoTables)
      for (const row of seeded[table]!) await db.insertInto(table).values(row).execute();
    const stored: { [table: string]: { [column: string]: unknown }[] } = {};
    for (const table of memoTables) stored[table] = await rows(table);
    const memory = new FakeAdapter(stored, { models: memoModels });
    for (const executor of [adapter, memory]) {
      const folders = await Folder.on(executor).order((f) => f.id).includes({ latestMemo: {}, latestStarred: {} }).all();
      expect(folders.map((f) => [f.latestMemo?.id ?? null, f.latestStarred?.id ?? null])).toEqual([
        [3, 1],
        [null, null],
      ]);
      const shelf = (await Shelf.on(executor).includes({ latestMemo: {} }).first())!;
      expect(shelf.latestMemo?.id).toBe(4);
      expect((await (await Folder.on(executor).where({ id: 1 }).first())!.latestStarred)?.id).toBe(1);
      expect((await Folder.on(executor).where((f) => f.latestMemo.text.eq("newest")).all()).map((f) => f.id)).toEqual([1]);
      expect((await Shelf.on(executor).where((s) => s.latestMemo.some((m) => m.starred.eq(true))).all()).length).toBe(1);
      expect((await Folder.on(executor).where((f) => f.latestMemo.some((m) => m.starred.eq(true))).all()).length).toBe(0);
    }
    capturedSql.length = 0;
    await Folder.on(capturing).includes({ latestMemo: {} }).all();
    expect(capturedSql[1]).toBe(
      'select "memos".* from (select "subject_id" as "$key" from "memos" where 1 = 0 union all select $1 union all select $2) as "$groups" ' +
        'inner join lateral (select * from "memos" where "subject_type" = $3 and "subject_id" = "$groups"."$key" order by "id" desc limit $4) as "memos" on 1 = 1',
    );
  });

  test("a scoped include and a scope call: the first row, if it is in the scope", async () => {
    for (const executor of [adapter, fake]) {
      const scoped = await Template.on(executor)
        .order((t) => t.id)
        .includes({ lowestRanked: Model.scoped(Version.scopes.drafts, {}) })
        .all();
      expect(scoped.map((t) => t.lowestRanked.drafts()?.id ?? null)).toEqual([null, 5, null, null]);
      const lazy = await Template.on(executor).order((t) => t.id).all();
      const ids: (number | null)[] = [];
      for (const template of lazy) ids.push((await template.lowestRanked.drafts())?.id ?? null);
      expect(ids).toEqual([null, 5, null, null]);
    }
    const statements = await captured(async (executor) => {
      const [template] = await Template.on(executor)
        .where({ id: 2 })
        .includes({ lowestRanked: Model.scoped(Version.scopes.drafts, {}) })
        .all();
      return (await Template.on(executor).where({ id: 2 }).first())!.lowestRanked.drafts().then(() => template);
    });
    expect(statements[1]).toBe(
      'select "versions".* from (select "template_id" as "$key" from "versions" where 1 = 0 union all select $1) as "$groups" ' +
        'inner join lateral (select * from "versions" where "template_id" = "$groups"."$key" order by "rank" asc nulls last, "id" asc limit $2) as "versions" on 1 = 1 ' +
        'where "saved_at" is null',
    );
    expect(statements[3]).toBe(
      'select * from "versions" where ((select "id" as "value" from "versions" where "template_id" = $1 ' +
        'order by "versions"."rank" asc nulls last, "versions"."id" asc limit $2) = "versions"."id" and "saved_at" is null) limit $3',
    );
  });

  test("a relation with no order: an ordinary hasOne, where two rows are the loud error on both executors", async () => {
    for (const executor of [adapter, fake])
      expect(
        (await Template.on(executor).where((t) => t.savedVersion.body.eq("plain")).all()).map((t) => t.id),
      ).toEqual([4]);
    // a second saved version for template 4: the path now sees two rows,
    // which is the loud error in SQL and in memory
    await db
      .insertInto("versions")
      .values({ id: 99, template_id: 4, body: "again", rank: null, saved_at: "2026-03-03T00:00:00Z", created_at: "2026-03-03T00:00:00Z" })
      .execute();
    try {
      const memory = new FakeAdapter(
        { templates: await rows("templates"), versions: await rows("versions") },
        { models: pickModels },
      );
      for (const executor of [adapter, memory])
        await expect(
          Template.on(executor).where((t) => t.savedVersion.body.eq("plain")).all(),
        ).rejects.toThrow(/more than one row|returned 2 rows/);
    } finally {
      await db.deleteFrom("versions").where("id", "=", 99).execute();
    }
  });

  test("Select.first composes with count, projection, order and limit, as over a table of the first rows", async () => {
    const first: Query.Select = {
      type: "select",
      model: "Version",
      table: "versions",
      conditions: [{ operand: { column: "body" }, op: "like", value: "long%" }],
      order: [{ operand: { column: "id" }, direction: "desc" }],
      includes: [],
      first: {
        per: "template_id",
        order: [
          { operand: { column: "created_at" }, direction: "desc", nulls: "last" },
          { operand: { column: "id" }, direction: "asc", nulls: "last" },
        ],
        filter: [{ operand: { column: "rank" }, op: "gte", value: 1 }],
      },
    };
    for (const executor of [adapter, fake]) {
      // first rows of the "long%" versions: 4 (template 1) and 5 (template 2)
      expect((await Statements.select(executor, first)).map((row) => row["id"])).toEqual([5, 4]);
      expect(await Statements.count(executor, first)).toBe(2);
      expect(await Statements.count(executor, { ...first, limit: 1 })).toBe(1);
      expect(
        await Statements.select(executor, {
          ...first,
          limit: 1,
          projection: { entries: [{ key: "body", value: { column: "body" } }] },
        }),
      ).toEqual([{ "$p:0": "long d" }]);
      // the filter applies to the first row only: rank >= 5 keeps version 4 alone
      expect(
        (
          await Statements.select(executor, {
            ...first,
            first: { ...first.first!, filter: [{ operand: { column: "rank" }, op: "gte", value: 5 }] },
          })
        ).map((row) => row["id"]),
      ).toEqual([4]);
    }
  });

  test("the three compilations agree: lateral join, window function (SQLite's form), and memory", async () => {
    // the same adapter declared as SQLite compiles the window form, which
    // Postgres runs too
    const windowed = new KyselyAdapter(
      new Kysely({ dialect: capturingDialect(pgliteDialect(client), capturedSql) }),
      { dialect: "sqlite", canonicalJson: true },
    );
    const read = async (executor: Adapter) =>
      (
        await Template.on(executor)
          .order((t) => t.id)
          .includes({
            draftVersion: { remarks: {} },
            lowestRanked: Model.scoped(Version.scopes.drafts, {}),
            rankedNullsFirst: {},
            longest: {},
          })
          .all()
      ).map((t) => [
        t.draftVersion?.id ?? null,
        t.draftVersion?.remarks.length ?? null,
        t.lowestRanked.drafts()?.id ?? null,
        t.rankedNullsFirst?.id ?? null,
        t.longest?.id ?? null,
      ]);
    const lateral = await read(adapter);
    capturedSql.length = 0;
    expect(await read(windowed)).toEqual(lateral);
    expect(capturedSql.filter((statement) => statement.includes("row_number() over")).length).toBe(4);
    expect(capturedSql.some((statement) => statement.includes("lateral"))).toBe(false);
    expect(await read(fake)).toEqual(lateral);
  });

  test("the lateral preload reads one row per parent through an index on (parent key, order column, id)", async () => {
    await sql`create table plan_branches (
      id integer primary key, company_id integer not null, city text not null, opened integer not null
    )`.execute(db);
    await sql`insert into plan_branches (id, company_id, city, opened)
      select n, n % 200, 'c', n % 37 from generate_series(1, 20000) as n`.execute(db);
    await sql`create index plan_branches_first on plan_branches (company_id, opened, id)`.execute(db);
    await sql`analyze plan_branches`.execute(db);
    const plan = await sql<{ "QUERY PLAN": string }>`explain (analyze, costs off, timing off, summary off)
      select "plan_branches".* from (select "company_id" as "$key" from "plan_branches" where 1 = 0
        union all select 1 union all select 2 union all select 3) as "$groups"
      inner join lateral (select * from "plan_branches" where "company_id" = "$groups"."$key"
        order by "opened" asc, "id" asc limit 1) as "plan_branches" on 1 = 1`.execute(db);
    const lines = plan.rows.map((row) => row["QUERY PLAN"]);
    process.env["ORM_EXPLAIN_LOG"] && (await import("node:fs")).appendFileSync(process.env["ORM_EXPLAIN_LOG"], lines.join("\n") + "\n");
    const text = lines.join("\n");
    expect(text).toMatch(/Index Scan using plan_branches_first/);
    // one row read per parent: the index scan runs three times, one row each
    expect(text).toMatch(/Index Scan using plan_branches_first[^\n]*rows=1(\.00)? loops=3/);
    expect(text).not.toMatch(/Sort|WindowAgg/);
  });

  test("more parents than the lateral driver takes: the window form answers, with the same rows", async () => {
    await sql`create table many_owners (id integer primary key)`.execute(db);
    await sql`create table many_items (id integer primary key, owner_id integer not null, n integer not null)`.execute(db);
    await sql`insert into many_owners select g from generate_series(1, 3500) g`.execute(db);
    await sql`insert into many_items select g, (g % 3500) + 1, g % 7 from generate_series(1, 7000) g`.execute(db);
    class ManyOwner extends Model.define("ManyOwner", "many_owners", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            top = Association.hasOne(ManyItem.order((i) => i.n, "desc"), { inverse: (i) => i.owner });
          },
      )
      .base() {}
    class ManyItem extends Model.define("ManyItem", "many_items", {
      id: Column.Int32,
      ownerId: Column.Int32.pipe(Column.foreignKey(() => ManyOwner)),
      n: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            owner = Association.belongsTo(ManyOwner);
          },
      )
      .base() {}
    capturedSql.length = 0;
    const all = await ManyOwner.on(capturing).includes({ top: {} }).all();
    expect(all.length).toBe(3500);
    expect(all.every((owner) => Number(owner.top?.ownerId) === Number(owner.id))).toBe(true);
    expect(capturedSql[1]).toContain("row_number() over");
    // within the bound the lateral form answers, with the same rows
    capturedSql.length = 0;
    const some = await ManyOwner.on(capturing).where((o) => o.id.lte(1000)).includes({ top: {} }).all();
    expect(capturedSql[1]).toContain("inner join lateral");
    const byId = new Map(all.map((owner) => [owner.id, owner.top?.id]));
    expect(some.every((owner) => owner.top?.id === byId.get(owner.id))).toBe(true);
  });

  test("a descending order over a non-nullable column carries no NULL placement, so an ordinary ascending index serves it", async () => {
    class PlanCompany extends Model.define("PlanCompany", "plan_companies", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            newest = Association.hasOne(PlanBranch.order((b) => b.opened, "desc"), { inverse: (b) => b.company });
          },
      )
      .base() {}
    class PlanBranch extends Model.define("PlanBranch", "plan_branches", {
      id: Column.Int32,
      companyId: Column.Int32.pipe(Column.foreignKey(() => PlanCompany)),
      city: Column.String,
      opened: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            company = Association.belongsTo(PlanCompany);
          },
      )
      .base() {}
    await sql`create table plan_companies (id integer primary key)`.execute(db);
    await sql`insert into plan_companies (id) values (1), (2), (3)`.execute(db);
    capturedSql.length = 0;
    const loaded = await PlanCompany.on(capturing).order((c) => c.id).includes({ newest: {} }).all();
    // opened = n % 37: the newest branch of each company has opened 36, lowest id first
    expect(loaded.map((c) => [c.newest?.opened, c.newest?.companyId])).toEqual([[36, 1], [36, 2], [36, 3]]);
    const statement = capturedSql[1]!;
    expect(statement).toContain('order by "opened" desc, "id" asc limit');
    // the adapter's own statement, with its parameters written in
    const literal = statement.replace("$1", "1").replace("$2", "2").replace("$3", "3").replace("$4", "1");
    const plan = await sql<{ "QUERY PLAN": string }>`explain (analyze, costs off, timing off, summary off, buffers off) ${sql.raw(literal)}`.execute(db);
    const text = plan.rows.map((row) => row["QUERY PLAN"]).join("\n");
    process.env["ORM_EXPLAIN_LOG"] && (await import("node:fs")).appendFileSync(process.env["ORM_EXPLAIN_LOG"], statement + "\n" + text + "\n");
    // the index is (company_id, opened, id), all ascending: the mixed
    // order desc/asc is served by reading the prefix, with at most an
    // incremental sort over one company's equal-opened rows, never the table
    expect(text).toMatch(/plan_branches_first/);
    expect(text).not.toMatch(/Seq Scan on plan_branches|WindowAgg/);
  });

  test("an existing record in a nested slot of a relation target gets the key and the plain-value conditions", async () => {
    // cover = Sheet.where({ kind: "cover" }).where(title like "%"); sheet 1
    // is template 1's, kind "page"
    const memory = new FakeAdapter({ templates: await rows("templates"), sheets: await rows("sheets") }, { models: pickModels });
    try {
      for (const executor of [adapter, memory]) {
        const sheet = (await Sheet.on(executor).where({ id: 1 }).first())!;
        expect([sheet.kind, sheet.templateId]).toEqual(["page", 1]);
        const template = (await Template.on(executor).where({ id: 2 }).first())!;
        const updated = await template.update({ cover: sheet });
        // the member is what was written
        expect([updated.cover.id, updated.cover.kind, updated.cover.templateId]).toEqual([1, "cover", 2]);
        const stored = (await Sheet.on(executor).where({ id: 1 }).first())!;
        expect([stored.kind, stored.templateId]).toEqual(["cover", 2]);
        // and a reload finds it through the member
        expect((await (await Template.on(executor).where({ id: 2 }).first())!.cover)?.id).toBe(1);
        // already pointing and already a cover: nothing is written
        const again = await (await Template.on(executor).where({ id: 2 }).first())!.update({ cover: stored });
        expect(again.cover.id).toBe(1);
      }
      capturedSql.length = 0;
      await db.updateTable("sheets").set({ kind: "page", template_id: 1 }).where("id", "=", 1).execute();
      const template = (await Template.on(capturing).where({ id: 2 }).first())!;
      await template.update({ cover: (await Sheet.on(capturing).where({ id: 1 }).first())! });
      expect(capturedSql.find((statement) => statement.startsWith("update"))).toMatch(
        /update "sheets" set .*"kind" = \$\d.*"template_id" = \$\d|update "sheets" set .*"template_id" = \$\d.*"kind" = \$\d/,
      );
    } finally {
      await db.updateTable("sheets").set({ kind: "page", template_id: 1 }).where("id", "=", 1).execute();
    }
  });

  test("composed into a hand-written kysely query through relation.filter", async () => {
    const filtered = await db
      .selectFrom("templates")
      .select("id")
      .where(adapter.filter(Template.where((t) => t.draftVersion.rank.gte(5))))
      .execute();
    expect(filtered.map((row) => row.id)).toEqual([1]);
  });
});
