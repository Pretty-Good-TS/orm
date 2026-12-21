import { describe, expect, test } from "vitest";
import { Schema, SchemaGetter } from "effect";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import Serialize from "../../src/model/Serialize.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { Charge, Note, PaymentMethod, Profile, User, seed } from "../helpers/models.js";

const InstantText = Schema.String.pipe(
  Schema.decodeTo(Schema.instanceOf(Temporal.Instant), {
    decode: SchemaGetter.transform((text: string) => Temporal.Instant.from(text)),
    encode: SchemaGetter.transform((instant: Temporal.Instant) => instant.toString()),
  }),
);

class Stamp extends Model.define("Stamp", "stamps", {
  id: Column.Int32,
  at: Column.Instant,
  endedAt: Column.Nullable(Column.Instant),
  big: Column.Int64.bigint,
  data: Column.Json(Schema.Struct({ when: InstantText, tags: Schema.Array(Schema.String) })),
  blob: Column.Nullable(Column.Json(Schema.Json)),
}).base() {}

const stamps = () =>
  new FakeAdapter(
    {
      stamps: [
        {
          id: 1,
          at: "2026-01-01T12:30:00.123Z",
          ended_at: null,
          big: "9223372036854775807",
          data: '{"when":"2026-02-01T00:00:00Z","tags":["a"]}',
          blob: '{"n":[1,{"k":null}]}',
        },
      ],
    },
    { models: [Stamp] },
  );

describe("toJSON: own columns", () => {
  test("serializes columns by property name, Temporal as ISO text, bigint as a string", async () => {
    const a = stamps();
    const stamp = (await Stamp.on(a).find(1))!;
    const before = a.calls.length;
    const out = stamp.toJSON();
    expect(out).toEqual({
      id: 1,
      at: "2026-01-01T12:30:00.123Z",
      endedAt: null,
      big: "9223372036854775807",
      data: { when: "2026-02-01T00:00:00Z", tags: ["a"] },
      blob: { n: [1, { k: null }] },
    });
    // the explicit call and the protocol agree
    expect(JSON.parse(JSON.stringify(stamp))).toEqual(out);
    // nothing under the association keys, nothing of the record's machinery
    expect(Object.keys(out)).toEqual(["id", "at", "endedAt", "big", "data", "blob"]);
    expect(a.calls.length).toBe(before);
  });

  test("a json column serializes through its schema's encode: a codec field is its encoded form on the explicit call", async () => {
    const stamp = (await Stamp.on(stamps()).find(1))!;
    expect(stamp.data.when).toBeInstanceOf(Temporal.Instant); // the record holds the instance
    expect(stamp.toJSON().data.when).toBe("2026-02-01T00:00:00Z");
    // unknown keys survive, as the column's own encode keeps them
    const extra = (await Stamp.on(
      new FakeAdapter(
        {
          stamps: [
            {
              id: 2,
              at: "2026-01-01T00:00:00Z",
              ended_at: null,
              big: 1,
              data: '{"when":"2026-02-01T00:00:00Z","tags":[],"note":"kept"}',
              blob: null,
            },
          ],
        },
        { models: [Stamp] },
      ),
    ).find(2))!;
    expect(extra.toJSON().data).toEqual({ when: "2026-02-01T00:00:00Z", tags: [], note: "kept" });
  });

  test("an unloaded association key is absent, not an empty object", async () => {
    const user = (await User.on(new FakeAdapter(seed())).find(1))!;
    expect(JSON.parse(JSON.stringify(user))).toEqual({ id: 1, email: "a@x.com", role: "admin" });
  });

  test("association handles are not enumerable: keys and spread see columns only", async () => {
    const user = (await User.on(new FakeAdapter(seed())).includes({ profile: {} }).find(1))!;
    expect(Object.keys(user)).toEqual(["id", "email", "role"]);
    expect(Object.keys({ ...user })).toEqual(["id", "email", "role"]);
    expect(user.profile!.bio).toBe("hi"); // the getter still serves
  });

  test("an instance constructed outside a query serializes its column properties as they are", () => {
    const bare = new User();
    expect(JSON.stringify(bare)).toBe("{}");
    (bare as { email?: string }).email = "x@y.com";
    expect(JSON.parse(JSON.stringify(bare))).toEqual({ email: "x@y.com" });
  });

  test("a json value mutated in memory to violate its schema fails loudly, naming the field", async () => {
    const stamp = (await Stamp.on(stamps()).find(1))!;
    (stamp as { data: unknown }).data = { when: stamp.data.when, tags: 5 };
    expect(() => JSON.stringify(stamp)).toThrow(/tags/);
  });

  test("Serialize.value converts a bigint and leaves every other value as it is", () => {
    expect(Serialize.value(BigInt(1))).toBe("1");
    expect(Serialize.value(undefined)).toBeUndefined();
    expect(Serialize.value(null)).toBeNull();
    expect(Serialize.value(1.5)).toBe(1.5);
    const list = [1, 2];
    const object = { a: 1 };
    expect(Serialize.value(list)).toBe(list);
    expect(Serialize.value(object)).toBe(object);
    // A Temporal value is not a scalar the serializer converts by sight;
    // its column's codec converts it (Serialize.column).
    const date = Temporal.PlainDate.from("2026-01-01");
    expect(Serialize.value(date)).toBe(date);
  });

  test("Serialize.column converts a temporal value through its column's codec, a bigint through value", () => {
    expect(Serialize.column(Column.PlainDate, Temporal.PlainDate.from("2026-01-01"))).toBe("2026-01-01");
    expect(Serialize.column(Column.Nullable(Column.Duration), Temporal.Duration.from("PT1H"))).toBe("PT1H");
    expect(Serialize.column(Column.Nullable(Column.Duration), null)).toBeNull();
    expect(Serialize.column(Column.Int64.bigint, BigInt(7))).toBe("7");
    expect(Serialize.column(Column.String, "text")).toBe("text");
  });

  test("Serialize.column serializes a json column as its schema's encoded object form, unknown keys kept", () => {
    const Doc = Column.Json(Schema.Struct({ when: InstantText, n: Schema.Number }));
    expect(
      Serialize.column(Doc, { when: Temporal.Instant.from("2026-01-01T00:00:00Z"), n: 1, extra: "kept" }),
    ).toEqual({ when: "2026-01-01T00:00:00Z", n: 1, extra: "kept" });
    expect(Serialize.column(Column.Nullable(Doc), null)).toBeNull();
    // a json column of string shape serializes as the string, not as text-in-text
    expect(Serialize.column(Column.Json(Schema.String), "x")).toBe("x");
    // no encoder is reachable for a column that is not a json column
    expect("jsonEncoder" in Column).toBe(false);
  });
});

class Owner extends Model.define("Owner", "owners", {
  id: Column.Int32,
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        pets = Association.hasMany(Pet, { inverse: (p) => p.owner });
      },
  )
  .base() {}

class Pet extends Model.define("Pet", "pets", {
  id: Column.Int32,
  ownerId: Column.Int32.pipe(Column.foreignKey(() => Owner)),
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        owner = Association.belongsTo(Owner);
      },
  )
  .base() {
  // A model's own toJSON (not the convention, but nothing stops it).
  toJSON() {
    return { ...Serialize.record(this), species: "cat" };
  }
}

describe("toJSON: served branches", () => {
  const strip = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

  test("a nested branch goes through the member's own toJSON, so the protocol and the explicit call agree at every level", async () => {
    const a = new FakeAdapter({
      owners: [{ id: 1, name: "o" }],
      pets: [{ id: 1, owner_id: 1, name: "p" }],
    });
    const owner = (await Owner.on(a).includes({ pets: {} }).find(1))!;
    const expected = { id: 1, name: "o", pets: [{ id: 1, ownerId: 1, name: "p", species: "cat" }] };
    expect(owner.toJSON()).toEqual(expected);
    expect(strip(owner)).toEqual(expected);
  });

  test("a full-set load serializes the branch, recursively, with no query", async () => {
    const a = new FakeAdapter(seed());
    const user = (await User.on(a).includes({ paymentMethods: { charges: {} } }).find(1))!;
    const before = a.calls.length;
    const out = user.toJSON();
    expect(out).toEqual({
      id: 1,
      email: "a@x.com",
      role: "admin",
      paymentMethods: [
        {
          id: 1,
          userId: 1,
          kind: "card",
          status: "ok",
          chargesCount: 10,
          charges: [
            { id: 1, paymentMethodId: 1, amount: 100 },
            { id: 2, paymentMethodId: 1, amount: 50 },
          ],
        },
        { id: 2, userId: 1, kind: "card", status: "expired", chargesCount: 0, charges: [] },
        {
          id: 3,
          userId: 1,
          kind: "bank",
          status: "ok",
          chargesCount: 2,
          charges: [{ id: 3, paymentMethodId: 3, amount: 25 }],
        },
      ],
    });
    expect(strip(user)).toEqual(out);
    expect(a.calls.length).toBe(before);
  });

  test("scoped, bare, and full loads mirror the serving rules", async () => {
    const a = new FakeAdapter(seed());
    // scoped only: the bare access is lazy, so the key is absent
    const scoped = (await User.on(a)
      .includes({ paymentMethods: PaymentMethod.scopes.cards })
      .find(1))!;
    expect(Object.keys(scoped.toJSON())).toEqual(["id", "email", "role"]);
    // scoped with children: still absent, since the bare set is not loaded
    const scopedDeep = (await User.on(a)
      .includes({ paymentMethods: Model.scoped(PaymentMethod.scopes.cards, { charges: {} }) })
      .find(1))!;
    expect("paymentMethods" in scopedDeep.toJSON()).toBe(false);
    // widening the scoped branch to the full set makes it serialize
    const widened = await scoped.include({ paymentMethods: {} });
    const before = a.calls.length;
    expect(widened.toJSON().paymentMethods.length).toBe(3);
    expect(a.calls.length).toBe(before);
  });

  test("a served-but-empty hasMany is [], an absent singular is null, key absence means not loaded", async () => {
    const a = new FakeAdapter(seed());
    const user2 = (await User.on(a).includes({ paymentMethods: {}, profile: {} }).find(2))!;
    const out = user2.toJSON();
    expect(out.profile).toBeNull(); // user 2 has no profile row
    expect(out.paymentMethods).toHaveLength(1);
    const user1 = (await User.on(a).includes({ profile: {} }).find(1))!;
    expect(user1.toJSON().profile).toEqual({ id: 1, userId: 1, bio: "hi" });
    expect("paymentMethods" in user1.toJSON()).toBe(false);
  });

  test("belongsTo serializes its record", async () => {
    const a = new FakeAdapter(seed());
    const profile = (await Profile.on(a).includes({ user: {} }).find(1))!;
    expect(profile.toJSON().user).toEqual({ id: 1, email: "a@x.com", role: "admin" });
  });

  test("a polymorphic branch serializes each row's own class with no added discriminator", async () => {
    const a = new FakeAdapter(seed());
    const notes = await Note.on(a).includes({ subject: {} }).order((n) => n.id).all();
    const byId = new Map(notes.map((n) => [Number(n.id), n.toJSON()]));
    expect(byId.get(1)!.subject).toEqual({ id: 1, email: "a@x.com", role: "admin" });
    expect(Object.keys(byId.get(2)!.subject as object)).toEqual([
      "id",
      "userId",
      "kind",
      "status",
      "chargesCount",
    ]);
    // the orphan note (null reference): served and absent, so null
    expect(byId.get(5)!.subject).toBeNull();
  });

  test("a through branch serializes like the plain kind, distinct by target", async () => {
    const a = new FakeAdapter(seed());
    const user = (await User.on(a)
      .includes({ organizations: {}, primaryOrganization: {} })
      .find(1))!;
    const out = user.toJSON();
    expect(out.organizations.map((o) => o.id)).toEqual([1, 2]);
    expect(out.primaryOrganization).toEqual({ id: 1, name: "Acme", plan: "pro" });
  });

  test("aggregates are never serialized: aggregate-only leaves the key absent, combined keeps the records", async () => {
    const a = new FakeAdapter(seed());
    const only = (await User.on(a)
      .includes({ paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()) })
      .find(1))!;
    expect("paymentMethods" in only.toJSON()).toBe(false);
    const combined = (await User.on(a)
      .includes({ paymentMethods: {} })
      .includes({ paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.cards().count()) })
      .find(1))!;
    const out = combined.toJSON();
    expect(out.paymentMethods).toHaveLength(3);
    expect(JSON.stringify(out)).not.toContain("count");
  });

  test("a two-way include serializes a finite tree", async () => {
    const a = new FakeAdapter(seed());
    const user = (await User.on(a).includes({ paymentMethods: { user: {} } }).find(1))!;
    const out = user.toJSON();
    const inner = out.paymentMethods[0]!.user;
    expect(inner).toEqual({ id: 1, email: "a@x.com", role: "admin" });
    expect("paymentMethods" in (inner as object)).toBe(false);
  });

  test("a record widened after load serializes what it now holds", async () => {
    const a = new FakeAdapter(seed());
    const user = (await User.on(a).find(1))!;
    expect("profile" in user.toJSON()).toBe(false);
    const widened = await user.include({ profile: {} });
    const before = a.calls.length;
    expect(widened.toJSON().profile).toEqual({ id: 1, userId: 1, bio: "hi" });
    // a new record: the receiver still serializes exactly the demand it was
    // loaded with (immutable-records.md)
    expect("profile" in user.toJSON()).toBe(false);
    expect(a.calls.length).toBe(before);
  });

  test("JSON.stringify over a loaded collection serializes every record", async () => {
    const a = new FakeAdapter(seed());
    const users = await User.on(a).includes({ profile: {} }).order((u) => u.id).all();
    expect(strip(users)).toEqual([
      { id: 1, email: "a@x.com", role: "admin", profile: { id: 1, userId: 1, bio: "hi" } },
      { id: 2, email: "b@x.com", role: "member", profile: null },
    ]);
  });
});

describe("toJSON: annotations", () => {
  test("every annotation serializes, enumerable or not, through its schema", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const pm = (await PaymentMethod.on(adapter)
      .includes([
        Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
        Preload.annotate(PaymentMethod, (pm) => ({ owner: pm.user.email }), { enumerable: false }),
      ])
      .find(1))!;
    expect(pm.toJSON()).toEqual({
      id: 1,
      userId: 1,
      kind: "card",
      status: "ok",
      chargesCount: 10,
      n: 2,
      owner: "a@x.com",
    });
    expect(JSON.parse(JSON.stringify(pm))).toMatchObject({ n: 2, owner: "a@x.com" });
  });

  test("a bigint-kinded annotation serializes as a string, a temporal as text, a null as null", async () => {
    const stamp = (await Stamp.on(stamps())
      .includes(Preload.annotate(Stamp, (s) => ({ b: s.big, when: s.at, e: s.endedAt })))
      .first())!;
    expect(stamp.toJSON()).toMatchObject({
      b: "9223372036854775807",
      when: "2026-01-01T12:30:00.123Z",
      e: null,
    });
  });

  test("a nested record's annotations ride its branch", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const user = (await User.on(adapter)
      .includes({
        paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
      })
      .find(1))!;
    expect(user.toJSON().paymentMethods.map((pm) => pm.n)).toEqual([2, 0, 1]);
  });
});
