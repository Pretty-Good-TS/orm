import Model from "../../src/Model.js";

export class User extends Model.define("User", "users", {
  id: Model.Number,
  email: Model.String,
  role: Model.Literal("admin", "member"),
})
  .scope({
    admins: Model.scope((q) => q.where({ role: "admin" }), {
      narrows: true,
      title: "Admins",
      expose: true,
    }),
    byEmail: (q) => (email: string) => q.where({ email }),
  })
  .base() {
  paymentMethods = Model.hasMany(PaymentMethod);
  profile = Model.hasOne(Profile);
  notes = Model.hasMany(Note, { as: (n) => n.subject });
  pinnedNote = Model.hasOne(Note, { as: (n) => n.subject });
  memberships = Model.hasMany(Membership);
  // source omitted: Membership has exactly one belongsTo targeting Organization
  organizations = Model.hasMany(Organization, { through: Membership });
  primaryOrganization = Model.hasOne(Organization, { through: Membership });

  static findByEmail(email: string) {
    return this.byEmail(email).first();
  }
}

export class Profile extends Model.define("Profile", "profiles", {
  id: Model.Number,
  userId: Model.Number,
  bio: Model.Nullable(Model.String),
})
  .scope({
    withBio: (q) => q.where((p) => p.bio.isNotNull()),
    bioless: (q) => q.where({ bio: null }),
  })
  .base() {
  user = Model.belongsTo(User, { inverse: (u) => u.profile });
}

export class PaymentMethod extends Model.define(
  "PaymentMethod",
  "payment_methods",
  {
    id: Model.Number,
    userId: Model.Number,
    kind: Model.Literal("card", "bank"),
    status: Model.Literal("ok", "expired"),
    chargesCount: Model.Number,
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
  .base() {
  user = Model.belongsTo(User, { inverse: (u) => u.paymentMethods });
  charges = Model.hasMany(Charge);
  notes = Model.hasMany(Note, { as: (n) => n.subject });
}

export class Charge extends Model.define("Charge", "charges", {
  id: Model.Number,
  paymentMethodId: Model.Number,
  amount: Model.Number,
}).base() {
  paymentMethod = Model.belongsTo(PaymentMethod, {
    inverse: (pm) => pm.charges,
  });
}

export class Note extends Model.define("Note", "notes", {
  id: Model.Number,
  subjectType: Model.Nullable(Model.Literal("User", "PaymentMethod")),
  subjectId: Model.Nullable(Model.Number),
  body: Model.String,
})
  .scope({
    short: (q) => q.where((n) => n.body.like("s%")),
  })
  .base() {
  subject = Model.belongsTo([User, PaymentMethod]);
}

export class Organization extends Model.define("Organization", "organizations", {
  id: Model.Number,
  name: Model.String,
  plan: Model.Literal("free", "pro"),
})
  .scope({
    pro: (q) => q.where({ plan: "pro" }),
    byPlan: (q) => (plan: "free" | "pro") => q.where({ plan }),
  })
  .base() {
  memberships = Model.hasMany(Membership);
  // explicit source: the selector form, picked off the join model's members
  members = Model.hasMany(User, { through: Membership, source: (m) => m.user });
}

export class Membership extends Model.define("Membership", "memberships", {
  id: Model.Number,
  userId: Model.Number,
  organizationId: Model.Number,
  role: Model.Literal("owner", "member"),
})
  .scope({
    owners: (q) => q.where({ role: "owner" }),
  })
  .base() {
  user = Model.belongsTo(User, { inverse: (u) => u.memberships });
  organization = Model.belongsTo(Organization, {
    inverse: (o) => o.memberships,
  });
}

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
  notes: [
    { id: 1, subject_type: "User", subject_id: 1, body: "self note" },
    { id: 2, subject_type: "PaymentMethod", subject_id: 1, body: "short card note" },
    { id: 3, subject_type: "User", subject_id: 1, body: "second" },
    { id: 4, subject_type: "User", subject_id: 2, body: "b note" },
    { id: 5, subject_type: null, subject_id: null, body: "orphan" },
  ],
});
