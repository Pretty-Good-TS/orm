import { Kysely, sql } from "kysely";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { pgliteDialect } from "../helpers/PGliteDialect.js";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Orm from "../../src/Orm.js";
import { Charge, PaymentMethod, Profile, User, seed } from "../helpers/models.js";

// The isomorphism proof rig: kysely over in-process PGlite (real Postgres,
// no server, no Node-only APIs in core).
let db: Kysely<any>;
let adapter: KyselyAdapter;

const resetTables = async () => {
  await db.deleteFrom("charges").execute();
  await db.deleteFrom("payment_methods").execute();
  await db.deleteFrom("profiles").execute();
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
    expect(user!.paymentMethods.cards().map((m: any) => m.id).sort()).toEqual([1, 2]);
    expect(user!.paymentMethods.byKind("bank").map((m: any) => m.id)).toEqual([3]);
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
      notes = Model.hasMany(() => TagNote, { foreignKey: "user_id" });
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
    const viaSql = await (lazyUser!.notes as any).notX();
    expect(viaSql.map((n: any) => n.id)).toEqual([2]);
    // served path — evaluated by the matcher from the full preloaded set
    const loadedUser = await TagUser.on(adapter).includes({ notes: {} }).find(1);
    const viaMatcher = (loadedUser!.notes as any).notX();
    expect(viaMatcher.map((n: any) => n.id)).toEqual([2]);
    // and the eq-null ≡ IS NULL definition agrees both ways too
    expect((await (lazyUser!.notes as any).untagged()).map((n: any) => n.id)).toEqual([3]);
    expect((loadedUser!.notes as any).untagged().map((n: any) => n.id)).toEqual([3]);
  });
});
