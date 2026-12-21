import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

export class User extends Model.define("User", "users", {
  // metadata combinators are inert at query time — this pins that the whole
  // suite behaves identically with them present
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  email: Column.String.pipe(Column.meta({ label: "Email", expose: true })),
  role: Column.Literal("admin", "member"),
})
  .associations(
    (Base) =>
      class extends Base {
        paymentMethods = Association.hasMany(PaymentMethod, { inverse: (p) => p.user });
        profile = Association.hasOne(Profile, { inverse: (p) => p.user });
        notes = Association.hasMany(Note, { inverse: (n) => n.subject });
        pinnedNote = Association.hasOne(Note, { inverse: (n) => n.subject });
        memberships = Association.hasMany(Membership, { inverse: (m) => m.user });
        // through paths are always explicit: the hop model and its two doors
        // (belongsTo members), in walking order — owner side first
        organizations = Association.hasMany(Organization, {
          through: Association.via(Membership, (m) => [m.user, m.organization]),
        });
        primaryOrganization = Association.hasOne(Organization, {
          through: Association.via(Membership, (m) => [m.user, m.organization]),
        });
        // multi-hop: consecutive hops meet at a shared class (Organization)
        features = Association.hasMany(Feature, {
          through: [
            Association.via(Membership, (m) => [m.user, m.organization]),
            Association.via(OrganizationFeature, (of) => [of.organization, of.feature]),
          ],
        });
      },
  )
  .scope({
    admins: Model.scope((q) => q.where({ role: "admin" }), {
      narrows: true,
      meta: { title: "Admins", expose: true },
    }),
    byEmail: (q) => (email: string) => q.where({ email }),
  })
  .base() {
  static findByEmail(email: string) {
    return this.byEmail(email).first();
  }
}

export class Profile extends Model.define("Profile", "profiles", {
  id: Column.Int32.pipe(Column.generated),
  userId: Column.Int32.pipe(Column.foreignKey(() => User)),
  bio: Column.Nullable(Column.String),
})
  .associations(
    (Base) =>
      class extends Base {
        user = Association.belongsTo(User);
      },
  )
  .scope({
    withBio: (q) => q.where((p) => p.bio.isNotNull()),
    bioless: (q) => q.where({ bio: null }),
  })
  .base() {}

export class PaymentMethod extends Model.define(
  "PaymentMethod",
  "payment_methods",
  {
    id: Column.Int32.pipe(Column.generated),
    userId: Column.Int32.pipe(Column.foreignKey(() => User)),
    kind: Column.Literal("card", "bank"),
    status: Column.Literal("ok", "expired"),
    chargesCount: Column.Int32,
  },
)
  .associations(
    (Base) =>
      class extends Base {
        user = Association.belongsTo(User);
        charges = Association.hasMany(Charge, { inverse: (c) => c.paymentMethod });
        notes = Association.hasMany(Note, { inverse: (n) => n.subject });
      },
  )
  .scope({
    cards: (q) => q.where({ kind: "card" }),
    ok: Model.scope((q) => q.where({ status: "ok" }), {
      narrows: { status: "ok" },
    }),
    byKind: (q) => (kind: "card" | "bank") => q.where({ kind }),
    busy: (q) => q.where((pm) => pm.chargesCount.gt(5)),
  })
  .base() {}

export class Charge extends Model.define("Charge", "charges", {
  id: Column.Int32.pipe(Column.generated),
  paymentMethodId: Column.Int32.pipe(Column.foreignKey(() => PaymentMethod)),
  amount: Column.Int32,
})
  .associations(
    (Base) =>
      class extends Base {
        paymentMethod = Association.belongsTo(PaymentMethod);
      },
  )
  .base() {}

export class Note extends Model.define("Note", "notes", {
  id: Column.Int32.pipe(Column.generated),
  ...Column.PolymorphicRef.columns.nullable({ subjectType: "type", subjectId: "id" }, () => [User, PaymentMethod]),
  body: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
      },
  )
  .scope({
    short: (q) => q.where((n) => n.body.like("s%")),
  })
  .base() {}

export class Organization extends Model.define("Organization", "organizations", {
  id: Column.Int32.pipe(Column.generated),
  name: Column.String,
  plan: Column.Literal("free", "pro"),
})
  .associations(
    (Base) =>
      class extends Base {
        memberships = Association.hasMany(Membership, { inverse: (m) => m.organization });
        // the reverse direction: same hop model, doors in the other walking order
        members = Association.hasMany(User, {
          through: Association.via(Membership, (m) => [m.organization, m.user]),
        });
      },
  )
  .scope({
    pro: (q) => q.where({ plan: "pro" }),
    byPlan: (q) => (plan: "free" | "pro") => q.where({ plan }),
  })
  .base() {}

export class Membership extends Model.define("Membership", "memberships", {
  id: Column.Int32.pipe(Column.generated),
  userId: Column.Int32.pipe(Column.foreignKey(() => User)),
  organizationId: Column.Int32.pipe(Column.foreignKey(() => Organization)),
  role: Column.Literal("owner", "member"),
})
  .associations(
    (Base) =>
      class extends Base {
        user = Association.belongsTo(User);
        organization = Association.belongsTo(Organization);
      },
  )
  .scope({
    owners: (q) => q.where({ role: "owner" }),
  })
  .base() {}

export class Feature extends Model.define("Feature", "features", {
  id: Column.Int32.pipe(Column.generated),
  name: Column.String,
  beta: Column.Boolean,
})
  .scope({
    stable: (q) => q.where({ beta: false }),
  })
  .base() {}

export class OrganizationFeature extends Model.define(
  "OrganizationFeature",
  "organization_features",
  {
    id: Column.Int32.pipe(Column.generated),
    organizationId: Column.Int32.pipe(Column.foreignKey(() => Organization)),
    featureId: Column.Int32.pipe(Column.foreignKey(() => Feature)),
  },
)
  .associations(
    (Base) =>
      class extends Base {
        organization = Association.belongsTo(Organization);
        feature = Association.belongsTo(Feature);
      },
  )
  .base() {}

export const seed = (): { [table: string]: { [column: string]: unknown }[] } => ({
  users: [
    { id: 1, email: "a@x.com", role: "admin" },
    { id: 2, email: "b@x.com", role: "member" },
  ],
  profiles: [{ id: 1, user_id: 1, bio: "hi" }],
  payment_methods: [
    { id: 1, user_id: 1, kind: "card", status: "ok", charges_count: 10 },
    { id: 2, user_id: 1, kind: "card", status: "expired", charges_count: 0 },
    { id: 3, user_id: 1, kind: "bank", status: "ok", charges_count: 2 },
    { id: 4, user_id: 2, kind: "bank", status: "expired", charges_count: 7 },
  ],
  charges: [
    { id: 1, payment_method_id: 1, amount: 100 },
    { id: 2, payment_method_id: 1, amount: 50 },
    { id: 3, payment_method_id: 3, amount: 25 },
  ],
  organizations: [
    { id: 1, name: "Acme", plan: "pro" },
    { id: 2, name: "Globex", plan: "free" },
    { id: 3, name: "Initech", plan: "pro" },
  ],
  memberships: [
    { id: 1, user_id: 1, organization_id: 1, role: "owner" },
    { id: 2, user_id: 1, organization_id: 2, role: "member" },
    // a second membership to the same organization: pins that through
    // collections are DISTINCT by target id
    { id: 3, user_id: 1, organization_id: 1, role: "member" },
    { id: 4, user_id: 2, organization_id: 1, role: "member" },
  ],
  features: [
    { id: 1, name: "sso", beta: false },
    { id: 2, name: "audit", beta: true },
    { id: 3, name: "api", beta: false },
  ],
  organization_features: [
    { id: 1, organization_id: 1, feature_id: 1 },
    { id: 2, organization_id: 1, feature_id: 2 },
    // org 2 shares feature 1 with org 1: pins multi-hop distinctness
    { id: 3, organization_id: 2, feature_id: 1 },
    { id: 4, organization_id: 3, feature_id: 3 },
  ],
  notes: [
    { id: 1, subject_type: "User", subject_id: 1, body: "self note" },
    { id: 2, subject_type: "PaymentMethod", subject_id: 1, body: "short card note" },
    { id: 3, subject_type: "User", subject_id: 1, body: "second" },
    { id: 4, subject_type: "User", subject_id: 2, body: "b note" },
    { id: 5, subject_type: null, subject_id: null, body: "orphan" },
  ],
});
