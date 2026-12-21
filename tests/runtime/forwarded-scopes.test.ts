import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import Adapter from "../../src/query/Adapter.js";
import Statements from "../helpers/statements.js";
import Query from "../../src/query/Query.js";
import { flattenScopes } from "../../src/plugins/flatten-scopes.js";
import { forwardScopes } from "../../src/plugins/forward-scopes.js";
import { lowerScopes } from "../../src/plugins/lower-scopes.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { PaymentMethod, User, seed } from "../helpers/models.js";

// Forwarded scopes (forwarded-scopes.md): the conditions-only contract, the
// annexed-group emission, the two edge plugins (forward-scopes /
// lower-scopes), and the flatten-scopes normalization. The kysely half of
// the executor pins (empty group compiles TRUE, filterAs through a group)
// lives in tests/integration/kysely.test.ts.

// Table twins below borrow the seeded charges rows. The shared Charge
// model's paymentMethodId is tagged "PaymentMethod.id", which the fk-tag
// check would (rightly) refuse against a twin owner, so the twins borrow
// through their own untagged definition.
const wireColumns = {
  id: Column.Int32,
  userId: Column.Int32,
  kind: Column.Literal("card", "bank"),
  status: Column.Literal("ok", "expired"),
  chargesCount: Column.Int32,
};

// The client edge's definitions...
class WirePM extends Model.define("WirePM", "payment_methods", wireColumns)
  .associations(
    (Base) =>
      class extends Base {
        user = Association.belongsTo(WireUser);
      },
  )
  .scope({
    ok: (q) => q.where({ status: "ok" }),
    // DIVERGENT from the backend def (card vs bank) — the feature, not a
    // bug: rows loaded through a forwarding edge reflect the BACKEND's
    // semantics.
    featured: (q) => q.where({ kind: "card" }),
    zero: (q) => q,
    // Native-bodied: remotely executable BECAUSE the function never
    // travels — the name does.
    heavy: (q) =>
      q.where(
        Condition.native("payment_methods", (eb) => eb("charges_count", ">", 5)),
      ),
    // Portable here; the BACKEND's def resolves to gated IR (re-entry pin).
    gated: (q) => q.where({ status: "ok" }),
    byKind: (q) => (kind: "card" | "bank") => q.where({ kind }),
    // Parametered but the arg never reaches the conditions — for the
    // unserializable-args-without-native skip.
    tricky: (q) => (_marker: unknown) => q.where({ status: "ok" }),
    trickyHeavy: (q) => (_marker: unknown) =>
      q.where(
        Condition.native("payment_methods", (eb) => eb("charges_count", ">", 5)),
      ),
    clientOnly: (q) => q.where({ kind: "card" }),
  })
  .base() {}

// ...and the backend edge's, same model NAME, its own semantics.
class BackendPM extends Model.define("WirePM", "payment_methods", wireColumns)
  .associations(
    (Base) =>
      class extends Base {
        user = Association.belongsTo(BackendUser);
      },
  )
  .scope({
    ok: (q) => q.where({ status: "ok" }),
    featured: (q) => q.where({ kind: "bank" }),
    // A zero-condition CLIENT scope resolves to the backend's REAL
    // conditions — exactly why flat emission (erasing the call) would be
    // wrong.
    zero: (q) => q.where({ status: "ok" }),
    heavy: (q) => q.where((pm) => pm.chargesCount.gt(5)),
    // Introduces IR the backend adapter cannot run — the gate re-entry pin.
    gated: (q) =>
      q.where(
        Condition.native("payment_methods", (eb) => eb("charges_count", ">", 5)),
      ),
    byKind: (q) => (kind: "card" | "bank") => q.where({ kind }),
    tricky: (q) => (_marker: unknown) => q.where({ status: "ok" }),
  })
  .base() {}

class WireUser extends Model.define("WireUser", "users", {
  id: Column.Int32,
  email: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        methods = Association.hasMany(WirePM, { inverse: (pm) => pm.user });
      },
  )
  .base() {}

class BackendUser extends Model.define("WireUser", "users", {
  id: Column.Int32,
  email: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        methods = Association.hasMany(BackendPM, { inverse: (pm) => pm.user });
      },
  )
  .base() {}

/** The two-edge rig: a backend FakeAdapter mounting lower-scopes (plus a
 * recorder OUTSIDE it, so re-entry is observable), and a client adapter
 * whose dispatch is a JSON wire hop into the backend's full stack — the
 * HTTP adapter's shape, minus HTTP. */
const makeEdges = (options?: {
  backendModels?: readonly { readonly modelName: string }[];
  mountLowerScopes?: boolean;
}) => {
  const seen: Exclude<Adapter.Request, { readonly kind: "insert" }>[] = [];
  const recorder: Adapter.Plugin = {
    name: "recorder",
    execute: Adapter.middleware((request, next) => {
      if (request.kind !== "insert") seen.push(request);
      return next(request);
    }),
  };
  const backend = new FakeAdapter(seed(), {
    plugins: [
      recorder,
      (options?.mountLowerScopes ?? true) &&
        lowerScopes({
          models: options?.backendModels ?? [BackendPM, BackendUser],
        }),
    ],
  });
  const hop = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const client: Adapter = {
    select: (q) => Statements.select(backend, hop(q)),
    count: (q) => Statements.count(backend, hop(q)),
    group: (q) => Statements.group(backend, hop(q)),
    insert: (q) => Statements.insert(backend, hop(q)),
    update: (q) => Statements.update(backend, hop(q)),
    delete: (q) => Statements.delete_(backend, hop(q)),
    classifyError: (error) => backend.classifyError(error),
    // A forwarding adapter declares what its BACKEND executes; natives come
    // from the forward-scopes contribution instead (the cure).
    capabilities: {
      correlatedSubqueries: true,
      scalarSubqueries: true,
      compositeComparisons: true,
      jsonEquality: true,
    },
    plugins: [forwardScopes()],
  };
  return { backend, client, seen };
};

describe("the conditions-only contract", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  class Bad extends Model.define("Bad", "payment_methods", {
    id: Column.Int32,
    userId: Column.Int32.pipe(Column.foreignKey(() => BadOwner)),
    kind: Column.Literal("card", "bank"),
  })
    // Every body here is refused at runtime; the `any` annotations are the
    // documented escape hatch that makes them WRITABLE at all (the
    // filter-shaped body type has no order/limit/offset/includes/terminals
    // — pinned in tests/types/filter-body.test-d.ts).
    .associations(
      (Base) =>
        class extends Base {
          owner = Association.belongsTo(BadOwner, { foreignKey: () => this.userId });
        },
    )
    .scope({
      ordered: (q: any) => q.order((pm: any) => pm.id),
      limited: (q: any) => q.limit(10),
      offsetted: (q: any) => q.offset(5),
      including: (q: any) => q.includes({ charges: {} }),
      curried: (q: any) => (n: number) => q.limit(n),
      rebuilt: (_q: any) => PaymentMethod.where({ kind: "card" }),
      terminal: (q: any) => q.all(),
    })
    .base() {}
  class BadOwner extends Model.define("BadOwner", "users", {
    id: Column.Int32,
  })
    .associations(
      (Base) =>
        class extends Base {
          bads = Association.hasMany(Bad, { inverse: (b) => b.owner });
        },
    )
    .base() {}

  test("a body that moves anything but conditions is refused at first application", () => {
    const bad = Bad.on(adapter) as any;
    expect(() => bad.ordered()).toThrow(/sets order/);
    expect(() => bad.limited()).toThrow(/sets limit/);
    expect(() => bad.offsetted()).toThrow(/sets offset/);
    expect(() => bad.including()).toThrow(/adds includes/);
    // curried bodies cannot be probed before their args exist — the same
    // refusal fires when the args arrive
    expect(() => bad.curried(3)).toThrow(/sets limit/);
    expect(() => bad.ordered()).toThrow(/conditions and nothing else/);
  });

  test("a body returning an unrelated or rebuilt relation is refused (append-only prefix)", () => {
    expect(() => (Bad.on(adapter) as any).rebuilt()).toThrow(
      /not built from the one its body received/,
    );
  });

  test("a body calling a terminal did not return a relation", () => {
    expect(() => (Bad.on(adapter) as any).terminal()).toThrow(
      /did not return a relation/,
    );
  });

  test("the contract holds in scope-expression positions too (one mechanism)", async () => {
    await expect(
      BadOwner.on(adapter)
        .includes({ bads: (Bad as any).scopes.limited })
        .all(),
    ).rejects.toThrow(/sets limit/);
  });
});

describe("group emission and the annex", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("every scope call emits an and-group annexed with the call's identity", async () => {
    await PaymentMethod.on(adapter).byKind("bank").all();
    const group = adapter.lastSelect().conditions[0]!;
    if (!("and" in group)) throw new Error("expected a group");
    expect(group[Query.scope]).toEqual({
      name: "byKind",
      args: ["bank"],
      model: "PaymentMethod",
    });
    // JSON.stringify sheds the symbol-keyed annex cleanly — the wire view
    // is the plain group
    expect(JSON.parse(JSON.stringify(group))).toEqual({
      and: [{ operand: { column: "kind" }, op: "eq", value: "bank" }],
    });
  });

  test("the annex survives a spread; a rebuild sheds it", async () => {
    await PaymentMethod.on(adapter).cards().all();
    const group = adapter.lastSelect().conditions[0]!;
    if (!("and" in group)) throw new Error("expected a group");
    const spread = { ...group };
    expect(spread[Query.scope]).toEqual(group[Query.scope]);
    const rebuilt = { and: group.and };
    expect(Query.scope in rebuilt).toBe(false);
  });

  test("a zero-condition scope emits an EMPTY group — TRUE through the matcher", async () => {
    class Zero extends Model.define("Zero", "payment_methods", {
      id: Column.Int32,
    })
      .scope({ everything: (q) => q })
      .base() {}
    const rows = await Zero.on(adapter).everything().all();
    expect(rows).toHaveLength(4);
    expect(json(adapter.lastSelect().conditions)).toEqual([{ and: [] }]);
  });

  test("gates see carriers INSIDE annexed groups: native, correlated, scalar", async () => {
    class Carrier extends Model.define("Carrier", "payment_methods", {
      id: Column.Int32,
      chargesCount: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            charges = Association.hasMany(CarrierCharge, { inverse: (c) => c.carrier });
          },
      )
      .scope({
        heavy: (q) =>
          q.where(
            Condition.native("payment_methods", (eb) =>
              eb("charges_count", ">", 5),
            ),
          ),
        // association-touching bodies annotate the refs param (the
        // documented pattern — the define chain cannot see subclass fields)
        spendy: (q) =>
          q.where((pm: any) =>
            pm.charges.some((c: any) => c.amount.gt(pm.chargesCount)),
          ),
        busyish: (q) => q.where((pm: any) => pm.charges.count().gte(2)),
      })
      .base() {}
    class CarrierCharge extends Model.define("TwinCharge", "charges", {
      id: Column.Int32,
      paymentMethodId: Column.Int32.pipe(Column.foreignKey(() => Carrier)),
      amount: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            carrier = Association.belongsTo(Carrier, { foreignKey: () => this.paymentMethodId });
          },
      )
      .base() {}
    // native has no in-memory plan anywhere: refused up front
    await expect(Carrier.on(adapter).heavy().all()).rejects.toThrow(
      /nativeConditions/,
    );
    // correlated / scalar carriers gate exactly as outside a group...
    const incapable = new FakeAdapter(seed(), {
      capabilities: { correlatedSubqueries: false, scalarSubqueries: false },
    });
    await expect(Carrier.on(incapable).spendy().all()).rejects.toThrow(
      /correlatedSubqueries/,
    );
    await expect(Carrier.on(incapable).busyish().all()).rejects.toThrow(
      /scalarSubqueries/,
    );
    // ...and execute identically through a capable executor (the same rows
    // the integration suite pins for this correlated filter: 1 and 3)
    expect((await Carrier.on(adapter).spendy().all()).map((c) => c.id)).toEqual(
      [1, 3],
    );
    expect(
      (await Carrier.on(adapter).busyish().all()).map((c) => c.id),
    ).toEqual([1]);
  });
});

describe("the two-edge round trip", () => {
  test("swap → wire hop → resolve; the backend's definitions win", async () => {
    const { seen, client } = makeEdges();
    const rows = await WirePM.on(client).featured().all();
    // client def says card; the backend's says bank — backend authority
    expect(rows.map((r) => r.id)).toEqual([3, 4]);
    // the wire carried the by-name arm, not the client's conditions
    expect(seen[0]!.query.conditions).toEqual([
      { scope: { name: "featured", args: [] }, model: "WirePM" },
    ]);
    // resolution re-entered the stack: the outer recorder observed the
    // RESOLVED statement as a first-class request — the backend's own
    // annexed-group emission (annex shed here by the json view only)
    expect(seen).toHaveLength(2);
    expect(json(seen[1]!.query.conditions)).toEqual([
      { and: [{ operand: { column: "kind" }, op: "eq", value: "bank" }] },
    ]);
  });

  test("bare where clauses stay inline beside traveling arms", async () => {
    const { seen, client } = makeEdges();
    await WirePM.on(client)
      .ok()
      .where((pm) => pm.chargesCount.gt(0))
      .all();
    expect(seen[0]!.query.conditions).toEqual([
      { scope: { name: "ok", args: [] }, model: "WirePM" },
      { operand: { column: "charges_count" }, op: "gt", value: 0 },
    ]);
  });

  test("args travel with the name", async () => {
    const { seen, client } = makeEdges();
    const rows = await WirePM.on(client).byKind("bank").all();
    expect(rows.map((r) => r.id)).toEqual([3, 4]);
    expect(seen[0]!.query.conditions).toEqual([
      { scope: { name: "byKind", args: ["bank"] }, model: "WirePM" },
    ]);
  });

  test("a zero-condition scope still forwards — the backend resolves it to real conditions", async () => {
    const { client } = makeEdges();
    const rows = await WirePM.on(client).zero().all();
    expect(rows.map((r) => r.id)).toEqual([1, 3]); // backend: status ok
  });

  test("a native-bodied scope executes remotely: the name travels, the function never does", async () => {
    const { seen, client } = makeEdges();
    const rows = await WirePM.on(client).heavy().all();
    expect(rows.map((r) => r.id)).toEqual([1, 4]); // backend: chargesCount > 5
    expect(seen[0]!.query.conditions).toEqual([
      { scope: { name: "heavy", args: [] }, model: "WirePM" },
    ]);
  });

  test("gate RE-ENTRY: a backend def introducing gated IR refuses before the round trip", async () => {
    const { backend, client } = makeEdges();
    await expect(WirePM.on(client).gated().all()).rejects.toThrow(
      /nativeConditions/,
    );
    expect(backend.selects()).toHaveLength(0);
  });

  test("update and delete forward their arms too", async () => {
    const { seen, client } = makeEdges();
    expect(await WirePM.on(client).featured().updateAll({ status: "ok" })).toBe(
      2, // the backend's featured (bank), never the client's (card)
    );
    expect(seen[0]!.kind).toBe("update");
    expect(seen[0]!.query.conditions).toEqual([
      { scope: { name: "featured", args: [] }, model: "WirePM" },
    ]);
    expect(await WirePM.on(makeEdges().client).featured().deleteAll()).toBe(2);
  });

  test("position: include scopes forward; loaded rows reflect the backend", async () => {
    const { seen, client } = makeEdges();
    const users = await WireUser.on(client)
      .includes({ methods: WirePM.scopes.featured })
      .all();
    const query = seen[0]!.query as Query.Select;
    const node = query.includes[0]!;
    if (!("conditions" in node)) throw new Error("wrong node kind");
    expect(node.conditions).toEqual([
      { scope: { name: "featured", args: [] }, model: "WirePM" },
    ]);
    // the serving identity is untouched — and EXACT-identity access serves
    // the backend-semantics rows without re-querying
    expect(node.scope).toEqual({ name: "featured", args: [] });
    const u1 = users.find((u) => u.id === 1)!;
    expect(u1.methods.featured().map((m: any) => m.id)).toEqual([3]);
  });

  test("position: exists-filter scopes forward inside subquery conditions", async () => {
    const { seen, client } = makeEdges();
    const users = await WireUser.on(client)
      .where((u) => u.methods.some(WirePM.scopes.featured))
      .all();
    // backend semantics (bank): both users hold one — client's (card) would
    // select user 1 alone
    expect(users.map((u) => u.id)).toEqual([1, 2]);
    const condition = seen[0]!.query.conditions[0]! as any;
    // the arm nests inside the subquery, where the statement's model is no
    // longer the context — why arms are self-contained (`model`)
    expect(condition.subquery.conditions).toEqual([
      { scope: { name: "featured", args: [] }, model: "WirePM" },
    ]);
  });

  test("position: aggregate-filter scopes forward inside scalar conditions", async () => {
    const { seen, client } = makeEdges();
    const users = await WireUser.on(client)
      .where((u) => u.methods.count(WirePM.scopes.featured).gte(1))
      .all();
    expect(users.map((u) => u.id)).toEqual([1, 2]); // backend bank-counts: 1 and 1
    const condition = seen[0]!.query.conditions[0]! as any;
    expect(condition.operand.scalar.conditions).toContainEqual({
      scope: { name: "featured", args: [] },
      model: "WirePM",
    });
  });

  test("position: a scalar component of a row-value comparison forwards its filter", async () => {
    const { seen, client } = makeEdges();
    const users = await WireUser.on(client)
      .where((u) => Condition.composite(u.methods.count(WirePM.scopes.featured), u.id).gte([1, 0]))
      .all();
    expect(users.map((u) => u.id)).toEqual([1, 2]); // backend bank-counts: 1 and 1
    const condition = seen[0]!.query.conditions[0]! as any;
    expect(condition.composite[0].scalar.conditions).toContainEqual({
      scope: { name: "featured", args: [] },
      model: "WirePM",
    });
  });

  test("position: ORDER-entry scalar filters forward", async () => {
    const { seen, client } = makeEdges();
    const users = await WireUser.on(client)
      .order((u) => u.methods.count(WirePM.scopes.ok), "desc")
      .all();
    expect(users.map((u) => u.id)).toEqual([1, 2]); // ok-counts: 2 vs 0
    const entry = (seen[0]!.query as Query.Select).order[0]! as any;
    expect(entry.operand.scalar.conditions).toContainEqual({
      scope: { name: "ok", args: [] },
      model: "WirePM",
    });
  });

  test("position: PROJECTION-entry scalar filters forward", async () => {
    const { seen, client } = makeEdges();
    const rows = await WireUser.on(client)
      .order((u) => u.id)
      .select((u) => ({ n: u.methods.count(WirePM.scopes.featured) }))
      .all();
    expect(rows).toEqual([{ n: 1 }, { n: 1 }]); // backend bank-counts
    const entry = (seen[0]!.query as Query.Select).projection!.entries[0]!
      .value as any;
    expect(entry.scalar.conditions).toContainEqual({
      scope: { name: "featured", args: [] },
      model: "WirePM",
    });
  });
});

describe("the forward-scopes refusal matrix", () => {
  test("a bare native outside any scope: wrap it in a scope", async () => {
    const { client } = makeEdges();
    await expect(
      WirePM.on(client)
        .where(
          Condition.native("payment_methods", (eb) => eb("id", ">", 0)),
        )
        .all(),
    ).rejects.toThrow(/wrap it in a scope/);
  });

  test("a native-carrying group with unserializable args: loud, naming the arg", async () => {
    const { client } = makeEdges();
    await expect(
      WirePM.on(client)
        .trickyHeavy(() => {})
        .all(),
    ).rejects.toThrow(/argument #0 does not survive JSON/);
  });

  test("unserializable args WITHOUT a native: the group stays lowered, not an error", async () => {
    const { seen, client } = makeEdges();
    const rows = await WirePM.on(client)
      .tricky(() => {})
      .all();
    // client semantics (its complete meaning) — no backend authority
    expect(rows.map((r) => r.id)).toEqual([1, 3]);
    expect(seen[0]!.query.conditions).toEqual([
      { and: [{ operand: { column: "status" }, op: "eq", value: "ok" }] },
    ]);
  });

  test("an arm reaching an executor without lower-scopes dies on execute-or-throw", async () => {
    const { client } = makeEdges({ mountLowerScopes: false });
    await expect(WirePM.on(client).featured().all()).rejects.toThrow(
      /lower-scopes/,
    );
  });

  test("an arm naming an unmounted model refuses, naming the option", async () => {
    const { client } = makeEdges({ backendModels: [BackendUser] });
    await expect(WirePM.on(client).featured().all()).rejects.toThrow(
      /no model named "WirePM"/,
    );
  });

  test("an arm naming a scope the backend lacks refuses inside resolution", async () => {
    const { client } = makeEdges();
    await expect(WirePM.on(client).clientOnly().all()).rejects.toThrow(
      /Unknown scope "clientOnly"/,
    );
  });
});

describe("flatten-scopes", () => {
  test("parity: grouped and flattened select identical rows; the statement reads flat", async () => {
    const grouped = new FakeAdapter(seed());
    const flat = new FakeAdapter(seed(), { plugins: [flattenScopes()] });
    const a = await PaymentMethod.on(grouped).cards().ok().all();
    const b = await PaymentMethod.on(flat).cards().ok().all();
    expect(b.map((pm) => pm.id)).toEqual(a.map((pm) => pm.id));
    // no json() here — the plugin itself stripped the annexes
    expect(flat.lastSelect().conditions).toEqual([
      { operand: { column: "kind" }, op: "eq", value: "card" },
      { operand: { column: "status" }, op: "eq", value: "ok" },
    ]);
  });

  test("single-member unwrap reaches every position — not/or/exists included", async () => {
    const flat = new FakeAdapter(seed(), { plugins: [flattenScopes()] });
    // exists filter: the group sits inside subquery conditions
    await User.on(flat)
      .where((u) => u.paymentMethods.some(PaymentMethod.scopes.cards))
      .all();
    expect((flat.lastSelect().conditions[0] as any).subquery.conditions).toEqual(
      [{ operand: { column: "kind" }, op: "eq", value: "card" }],
    );
    // `every` negates the group under NOT
    await User.on(flat)
      .where((u) => u.paymentMethods.every(PaymentMethod.scopes.cards))
      .all();
    expect(
      (flat.lastSelect().conditions[0] as any).not.subquery.conditions,
    ).toEqual([{ not: { operand: { column: "kind" }, op: "eq", value: "card" } }]);
    // OR include expressions: one group per branch, each unwrapped
    await User.on(flat)
      .includes({
        paymentMethods: Model.or(
          PaymentMethod.scopes.cards,
          PaymentMethod.scopes.byKind("bank"),
        ),
      })
      .all();
    const node = flat.lastSelect().includes[0]! as any;
    expect(node.conditions).toEqual([
      {
        or: [
          { operand: { column: "kind" }, op: "eq", value: "card" },
          { operand: { column: "kind" }, op: "eq", value: "bank" },
        ],
      },
    ]);
  });

  test("multi-member and empty groups stay grouped (annexes stripped)", async () => {
    class Multi extends Model.define("Multi", "payment_methods", {
      id: Column.Int32,
      kind: Column.Literal("card", "bank"),
      status: Column.Literal("ok", "expired"),
    })
      .scope({
        okCards: (q) => q.where({ kind: "card", status: "ok" }),
        everything: (q) => q,
      })
      .base() {}
    const flat = new FakeAdapter(seed(), { plugins: [flattenScopes()] });
    expect((await Multi.on(flat).okCards().all()).map((m) => m.id)).toEqual([1]);
    expect(flat.lastSelect().conditions).toEqual([
      {
        and: [
          { operand: { column: "kind" }, op: "eq", value: "card" },
          { operand: { column: "status" }, op: "eq", value: "ok" },
        ],
      },
    ]);
    expect(await Multi.on(flat).everything().all()).toHaveLength(4);
    expect(flat.lastSelect().conditions).toEqual([{ and: [] }]);
  });

  test("the known-empty fast path resurfaces (mount flatten OUTSIDE the lowering plugin)", async () => {
    class FS extends Model.define("FS", "payment_methods", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            charges = Association.hasMany(FSCharge, { inverse: (c) => c.fs });
          },
      )
      .scope({
        whale: (q) =>
          q.where((pm: any) => pm.charges.some((c: any) => c.amount.gt(1000))),
      })
      .base() {}
    class FSCharge extends Model.define("TwinCharge", "charges", {
      id: Column.Int32,
      paymentMethodId: Column.Int32.pipe(Column.foreignKey(() => FS)),
      amount: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            fs = Association.belongsTo(FS, { foreignKey: () => this.paymentMethodId });
          },
      )
      .base() {}
    // without flatten: the lowered `in []` sits INSIDE the group — the fast
    // path misses it; correctness is unaffected (the matcher selects nothing)
    const grouped = new FakeAdapter(seed(), {
      plugins: [lowerUncorrelatedSubqueries()],
    });
    expect(await FS.on(grouped).whale().all()).toEqual([]);
    expect(grouped.selects().some((q) => q.table === "payment_methods")).toBe(
      true,
    );
    // with flatten outside: the group unwraps to top level and the outer
    // round trip is skipped entirely
    const flat = new FakeAdapter(seed(), {
      plugins: [flattenScopes(), lowerUncorrelatedSubqueries()],
    });
    expect(await FS.on(flat).whale().all()).toEqual([]);
    expect(flat.selects().some((q) => q.table === "payment_methods")).toBe(
      false,
    );
  });
});
