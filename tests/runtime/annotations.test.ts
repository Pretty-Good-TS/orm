import { beforeEach, describe, expect, test } from "vitest";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import Preload from "../../src/model/Preload.js";
import Orm from "../../src/Orm.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { Charge, PaymentMethod, User, seed } from "../helpers/models.js";
import { configureAdapter } from "../helpers/registry.js";
import Model from "../../src/Model.js";

// The annotation face (annotations.md): Preload.annotate is the primitive,
// specs sit anywhere a preload spec does, the member is sync and typed,
// `enumerable` decides what plain JavaScript sees, last wins across specs,
// and a key colliding with a record member is refused before any row loads.

const twice = Derivation.define("test.twice", [Column.Int32, Column.Int64.number])<{
  readonly by: number;
}>((value, { by }) => value * by).output(Column.Int64.number);

describe("Preload.annotate at the root", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    Orm.configure({ annotations: undefined });
  });

  test("members land decoded, sync, beside the columns; the IR carries the arm", async () => {
    const withCounts = Preload.annotate(PaymentMethod, (pm) => ({
      n: pm.charges.count(),
      total: pm.charges.sum((c) => c.amount),
      doubled: twice(pm.chargesCount, { by: 2 }),
      ownerEmail: pm.user.email,
    }));
    const pms = await PaymentMethod.on(adapter)
      .includes(withCounts)
      .order((pm) => pm.id)
      .all();
    expect(pms.map((pm) => [pm.id, pm.n, pm.total, pm.doubled, pm.ownerEmail])).toEqual([
      [1, 2, 150, 20, "a@x.com"],
      [2, 0, null, 0, "a@x.com"],
      [3, 1, 25, 4, "a@x.com"],
      [4, 0, null, 14, "b@x.com"],
    ]);
    const query = adapter.lastSelect();
    expect(query.annotations!.entries).toHaveLength(4);
    expect(json(query.annotations!.entries[2])).toEqual({
      derived: { of: { column: "charges_count" }, name: "test.twice", args: { by: 2 }, kind: "int64" },
    });
    expect(query.includes).toEqual([]);
  });

  test("enumerable by default: keys, spread, and assignment refusal", async () => {
    const pm = (await PaymentMethod.on(adapter)
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })))
      .find(1))!;
    expect(Object.keys(pm)).toContain("n");
    expect({ ...pm }.n).toBe(2);
    expect(() => {
      (pm as { n: number }).n = 5;
    }).toThrow(TypeError);
  });

  test("enumerable: false per spec: a hidden getter, like an association member", async () => {
    const pm = (await PaymentMethod.on(adapter)
      .includes(
        Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() }), { enumerable: false }),
      )
      .find(1))!;
    expect(pm.n).toBe(2);
    expect(Object.keys(pm)).not.toContain("n");
    expect({ ...pm }).not.toHaveProperty("n");
  });

  test("the program default is Orm.config.annotations.enumerable; per spec wins", async () => {
    Orm.configure({ annotations: { enumerable: false } });
    const hidden = (await PaymentMethod.on(adapter)
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })))
      .find(1))!;
    expect(Object.keys(hidden)).not.toContain("n");
    const shown = (await PaymentMethod.on(adapter)
      .includes(
        Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() }), { enumerable: true }),
      )
      .find(1))!;
    expect(Object.keys(shown)).toContain("n");
  });

  test("an empty pick is refused by name, at include time, before any row loads", async () => {
    await expect(
      PaymentMethod.on(adapter)
        .includes(Preload.annotate(PaymentMethod, () => ({})))
        .all(),
    ).rejects.toThrow(/includes on model PaymentMethod: an empty pick annotates nothing/);
    expect(adapter.calls).toEqual([]);
  });

  test("the pick does not run at spec creation", () => {
    let ran = 0;
    Preload.annotate(PaymentMethod, (pm) => {
      ran += 1;
      return { n: pm.charges.count() };
    });
    expect(ran).toBe(0);
  });

  test("a null-valued annotation is null, enumerable or not", async () => {
    const pm = (await PaymentMethod.on(adapter)
      .includes(
        Preload.annotate(PaymentMethod, (pm) => ({ top: pm.charges.max((c) => c.amount) })),
      )
      .find(2))!;
    expect(pm.top).toBeNull();
    expect(Object.keys(pm)).toContain("top");
    const hidden = (await PaymentMethod.on(adapter)
      .includes(
        Preload.annotate(PaymentMethod, (pm) => ({ top: pm.charges.max((c) => c.amount) }), {
          enumerable: false,
        }),
      )
      .find(2))!;
    expect(hidden.top).toBeNull();
  });

  test("record.include(spec) adds and refreshes annotation members", async () => {
    const pm = (await PaymentMethod.on(adapter).find(1))!;
    expect("n" in pm).toBe(false);
    const withN = await pm.include(
      Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
    );
    expect(withN).not.toBe(pm);
    expect("n" in pm).toBe(false);
    expect(withN.n).toBe(2);
    adapter.tables["charges"]!.push({ id: 9, payment_method_id: 1, amount: 1 });
    const again = await pm.include(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })));
    expect(again.n).toBe(3);
    expect(withN.n).toBe(2);
    // A later include with a different spec keeps the earlier member
    // (the merged demand refetches annotations) and refreshes it.
    const withK = await withN.include(Preload.annotate(PaymentMethod, (pm) => ({ k: pm.kind })));
    expect(withK.n).toBe(3);
    expect(withK.k).toBe("card");
  });

  test("the same key across specs: last wins, enumerable setting included", async () => {
    const pm = (await PaymentMethod.on(adapter)
      .includes(
        Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count(), k: pm.kind }), {
          enumerable: false,
        }),
      )
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.sum((c) => c.amount) })))
      .find(1))!;
    expect(pm.n).toBe(150);
    expect(pm.k).toBe("card");
    expect(Object.keys(pm)).toContain("n");
    expect(Object.keys(pm)).not.toContain("k");
    expect(adapter.lastSelect().annotations!.entries).toHaveLength(2);
  });
});

describe("nested specs", () => {
  test("a spec under an include annotates the included records on their own fetch", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const user = (await User.on(adapter)
      .includes({
        paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
      })
      .find(1))!;
    expect(user.paymentMethods.map((pm) => [pm.id, pm.n])).toEqual([
      [1, 2],
      [2, 0],
      [3, 1],
    ]);
    const node = adapter.lastSelect().includes[0] as { annotations: Query.Annotations };
    expect(node.annotations.entries).toHaveLength(1);
  });

  test("a spec composed with a child tree under one key", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const user = (await User.on(adapter)
      .includes({
        paymentMethods: [
          { charges: {} },
          Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
        ],
      })
      .find(1))!;
    expect(user.paymentMethods[0]!.n).toBe(2);
    expect(user.paymentMethods[0]!.charges).toHaveLength(2);
  });

  test("a spec composed with a scoped branch keeps both the scope and the annotation", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const user = (await User.on(adapter)
      .includes({
        paymentMethods: [
          PaymentMethod.scopes.cards,
          Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
        ],
      })
      .find(1))!;
    expect(user.paymentMethods.cards().map((pm) => [pm.id, pm.n])).toEqual([
      [1, 2],
      [2, 0],
    ]);
  });

  test("a spec under a polymorphic branch is refused by name", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const { Note } = await import("../helpers/models.js");
    await expect(
      Note.on(adapter)
        .includes({ subject: Preload.annotate(User, (u) => ({ e: u.email })) } as never)
        .all(),
    ).rejects.toThrow(/Polymorphic association "subject" on model Note/);
  });
});

describe("the include door", () => {
  test("an array of trees and specs, last wins in array order", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const a = Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count(), k: pm.kind }));
    const b = Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.sum((c) => c.amount) }));
    const pm = (await PaymentMethod.on(adapter).includes([{ charges: {} }, a, b]).find(1))!;
    expect(pm.n).toBe(150);
    expect(pm.k).toBe("card");
    expect(pm.charges).toHaveLength(2);
    expect(adapter.lastSelect().annotations!.entries).toHaveLength(2);
  });

  test("the chain order is the fold order", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const pm = (await PaymentMethod.on(adapter)
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.sum((c) => c.amount) })))
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })))
      .find(1))!;
    expect(pm.n).toBe(2);
  });

  test("an empty array is refused by name", () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod] });
    expect(() => PaymentMethod.on(adapter).includes([] as never)).toThrow(
      /includes\(\[\]\) on model PaymentMethod loads nothing; pass at least one tree/,
    );
  });

  test("record.include takes the array form too", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const pm = (await PaymentMethod.on(adapter).find(1))!;
    const loaded = await pm.include([
      { charges: {} },
      Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
    ]);
    expect(loaded.n).toBe(2);
    expect(loaded.charges).toHaveLength(2);
  });
});

describe("the annotate verb", () => {
  test("is sugar over a root spec and composes with includes", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const pms = await PaymentMethod.on(adapter)
      .cards()
      .annotate((pm) => ({ n: pm.charges.count() }))
      .includes({ user: {} })
      .annotate((pm) => ({ n: pm.charges.sum((c) => c.amount) }), { enumerable: false })
      .order((pm) => pm.id)
      .all();
    expect(pms.map((pm) => [pm.id, pm.n, pm.user!.email])).toEqual([
      [1, 150, "a@x.com"],
      [2, null, "a@x.com"],
    ]);
    expect(Object.keys(pms[0]!)).not.toContain("n");
  });

  test("the static form", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    configureAdapter(adapter);
    try {
      const pm = (await PaymentMethod.annotate((pm) => ({ n: pm.charges.count() })).find(3))!;
      expect(pm.n).toBe(1);
    } finally {
      Orm.configure({ adapter: undefined });
    }
  });
});

describe("member collisions at runtime", () => {
  test("a column, an association, the record surface, and a class getter are refused before any row loads", async () => {
    class Labeled extends Model.define("Labeled", "labeled", {
      id: Column.Int32,
      name: Column.String,
    }).base() {
      get label(): string {
        return `#${this.name}`;
      }
    }
    const adapter = new FakeAdapter({ labeled: [{ id: 1, name: "x" }] }, { models: [Labeled] });
    const refused = async (key: string) =>
      expect(
        Labeled.on(adapter)
          .includes(Preload.annotate(Labeled, (l: any) => ({ [key]: l.name })))
          .all(),
      ).rejects.toThrow(
        new RegExp(`includes on model Labeled: annotation "${key}" collides with an existing member`),
      );
    await refused("name");
    await refused("label");
    await refused("include");
    await refused("toJSON");
    expect(adapter.calls).toEqual([]);
    await expect(
      PaymentMethod.on(new FakeAdapter(seed(), { models: [PaymentMethod, Charge] }))
        .includes(Preload.annotate(PaymentMethod, (pm: any) => ({ charges: pm.kind })))
        .all(),
    ).rejects.toThrow(/includes on model PaymentMethod: annotation "charges" collides/);
  });

  test("a nested collision names the target model", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    await expect(
      User.on(adapter)
        .includes({
          paymentMethods: Preload.annotate(PaymentMethod, (pm: any) => ({ status: pm.kind })),
        })
        .all(),
    ).rejects.toThrow(/includes on model PaymentMethod: annotation "status" collides/);
    expect(adapter.calls).toEqual([]);
  });
});

describe("annotations beside other annotation consumers", () => {
  test("the buckets form of groupBy keeps a relation's own annotations: derived keys append after them", async () => {
    const adapter = new FakeAdapter(seed(), { models: [Charge, PaymentMethod] });
    const buckets = await Charge.on(adapter)
      .annotate((c) => ({ doubled: twice(c.amount, { by: 2 }), id2: c.id }))
      .groupBy((c) => twice(c.amount, { by: 3 }))
      .all();
    expect([...buckets.keys()].sort((a, b) => a! - b!)).toEqual([75, 150, 300]);
    const [top] = buckets.get(300)!;
    expect([top!.id, top!.doubled, top!.id2]).toEqual([1, 200, 1]);
    expect(adapter.lastSelect().annotations!.entries).toHaveLength(3);
  });

  test("an own class field is refused as a key, like a getter", async () => {
    class Tagged extends Model.define("Tagged", "tagged", {
      id: Column.Int32,
      name: Column.String,
    }).base() {
      displayName = "";
    }
    const adapter = new FakeAdapter({ tagged: [{ id: 1, name: "x" }] }, { models: [Tagged] });
    await expect(
      Tagged.on(adapter)
        .includes(Preload.annotate(Tagged, (t: any) => ({ displayName: t.name })))
        .all(),
    ).rejects.toThrow(/annotation "displayName" collides with an existing member/);
    expect(adapter.calls).toEqual([]);
  });

  test("a bare ref instead of an object pick is refused by shape, derived refs included", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge] });
    await expect(
      PaymentMethod.on(adapter)
        .annotate((pm) => twice(pm.chargesCount, { by: 2 }) as never)
        .all(),
    ).rejects.toThrow(/takes an object pick/);
    await expect(
      PaymentMethod.on(adapter)
        .annotate((pm) => pm.kind as never)
        .all(),
    ).rejects.toThrow(/takes an object pick/);
    expect(() => PaymentMethod.on(adapter).select((pm) => twice(pm.chargesCount, { by: 2 }) as never)).toThrow(
      /takes an object pick/,
    );
  });
});
