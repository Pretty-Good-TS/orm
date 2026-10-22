import { describe, expectTypeOf, test } from "vitest";
import { type Brand, Schema, SchemaGetter } from "effect";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import { Charge, Note, PaymentMethod, Profile, User } from "../helpers/models.js";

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

class Big extends Model.define("Big", "bigs", {
  id: Column.Int64.bigint,
  name: Column.String,
}).base() {
  nickname = "";
  // Returns a plain value: a getter that hands a column value back verbatim
  // carries the column's kind brand and reads as a column.
  get label() {
    return this.name.length;
  }
}

describe("Serialized", () => {
  test("only columns and loaded branches: an instance field or getter the walk never emits has no key", async () => {
    const big = (await Big.first())!;
    expectTypeOf(big.toJSON().name).toEqualTypeOf<string>();
    // @ts-expect-error not a column, so not serialized
    void big.toJSON().nickname;
    // @ts-expect-error not a column, so not serialized
    void big.toJSON().label;
  });

  test("a bigint id serializes to a string that keeps its identity tag", async () => {
    const big = (await Big.first())!;
    expectTypeOf(big.toJSON().id).toEqualTypeOf<string & Brand.Brand<"Big.id">>();
  });

  test("columns: Temporal and bigint as string, a json column as its schema's encoded side, kind brand off and id tag kept", async () => {
    const stamp = (await Stamp.first())!;
    const out = stamp.toJSON();
    expectTypeOf(out.at).toEqualTypeOf<string>();
    expectTypeOf(out.endedAt).toEqualTypeOf<string | null>();
    expectTypeOf(out.big).toEqualTypeOf<string>();
    expectTypeOf(out.data.when).toEqualTypeOf<string>(); // the codec's encoded side, exact
    expectTypeOf(out.data.tags).toEqualTypeOf<readonly string[]>();
    expectTypeOf(out.blob).toEqualTypeOf<Schema.Json | null>();
    const user = (await User.first())!;
    expectTypeOf(user.toJSON().id).toEqualTypeOf<Column.Unkinded<User["id"]>>(); // the User.id tag stays
    expectTypeOf(user.toJSON().id).toMatchTypeOf<number>();
    expectTypeOf(user.toJSON().role).toEqualTypeOf<"admin" | "member">();
  });

  test("an unloaded branch has no key; a loaded one recurses", async () => {
    const bare = (await User.first())!;
    // @ts-expect-error not loaded, so not serialized
    void bare.toJSON().paymentMethods;
    const loaded = (await User.includes({ paymentMethods: { charges: {} } }).first())!;
    const out = loaded.toJSON();
    expectTypeOf(out.paymentMethods[0]!.charges[0]!.amount).toEqualTypeOf<number>();
    // @ts-expect-error charges' paymentMethod was not included
    void out.paymentMethods[0]!.charges[0]!.paymentMethod;
    // @ts-expect-error the serialized shape has no include door
    void out.include;
    // @ts-expect-error the serialized shape carries no handle verbs
    void out.paymentMethods.count;
  });

  test("scoped-only loads serialize nothing under the key; aggregate-only too", async () => {
    const scoped = (await User.includes({ paymentMethods: PaymentMethod.scopes.cards }).first())!;
    // @ts-expect-error scoped only: the bare access is lazy
    void scoped.toJSON().paymentMethods;
    const scopedDeep = (await User.includes({
      paymentMethods: Model.scoped(PaymentMethod.scopes.cards, { charges: {} }),
    }).first())!;
    // @ts-expect-error scoped with children is still not the full set
    void scopedDeep.toJSON().paymentMethods;
    const aggregateOnly = (await User.includes({
      paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()),
    }).first())!;
    // @ts-expect-error aggregate-only: no records loaded
    void aggregateOnly.toJSON().paymentMethods;
    const combined = (await User.includes({ paymentMethods: {} })
      .includes({ paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()) })
      .first())!;
    expectTypeOf(combined.toJSON().paymentMethods[0]!.kind).toEqualTypeOf<"card" | "bank">();
    const merged = (await User.includes({ paymentMethods: [PaymentMethod.scopes.cards, {}] }).first())!;
    expectTypeOf(merged.toJSON().paymentMethods[0]!.kind).toEqualTypeOf<"card" | "bank">();
  });

  test("singular kinds are record or null; polymorphic is the targets' union or null", async () => {
    const user = (await User.includes({ profile: {}, primaryOrganization: {} }).first())!;
    expectTypeOf(user.toJSON().profile).toEqualTypeOf<Model.Serialized<Profile> | null>();
    expectTypeOf(user.toJSON().primaryOrganization!.plan).toEqualTypeOf<"free" | "pro">();
    const profile = (await Profile.includes({ user: {} }).first())!;
    // a belongsTo over a non-nullable key is present, so never null (writes.md §7)
    expectTypeOf(profile.toJSON().user).toEqualTypeOf<Model.Serialized<User>>();
    const note = (await Note.includes({ subject: {} }).first())!;
    expectTypeOf(note.toJSON().subject).toEqualTypeOf<
      Model.Serialized<User> | Model.Serialized<PaymentMethod> | null
    >();
  });

  test("Model.Serialized names the output of a demand", async () => {
    type Out = Model.Serialized<User, { paymentMethods: { charges: {} } }>;
    const loaded = (await User.includes({ paymentMethods: { charges: {} } }).first())!;
    const out: Out = loaded.toJSON();
    expectTypeOf(out.paymentMethods[0]!.charges).toEqualTypeOf<readonly Model.Serialized<Charge>[]>();
    // @ts-expect-error an under-loaded record does not satisfy the demand
    const under: Out = (await User.includes({ paymentMethods: {} }).first())!.toJSON();
    void under;
  });
});
