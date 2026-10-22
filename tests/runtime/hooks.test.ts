import { describe, expect, test } from "vitest";
import { Context, Effect } from "effect";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";
import type Adapter from "../../src/query/Adapter.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { configureAdapter } from "../helpers/registry.js";

// Hooks at runtime (writes.md §6, §9): the order of a write, patches that
// win over the payload, the resolved `changes`, failing hooks rolling the
// write back, promise hooks on the Effect lane's rules, bulk verbs
// skipping hooks, and the transaction every hooked write runs in.

class Boom extends Error {
  readonly _tag = "Boom";
}
class Audit extends Context.Service<Audit, { readonly log: (line: string) => void }>()("test/Audit") {}

const steps: string[] = [];

class Comment extends Model.define("Comment", "comments", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  ticketId: Column.Int32.pipe(Column.foreignKey(() => Ticket)),
  body: Column.String,
}).base() {
  ticket = Association.belongsTo(Ticket);
}

class Ticket extends Model.define("Ticket", "tickets", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  title: Column.String,
  slug: Column.String,
  status: Column.Literal("open", "pending", "closed").pipe(Column.defaultTo("open")),
  touched: Column.String.pipe(Column.generate(() => "generated", { onUpdate: true })),
  counter: Column.Int32.pipe(Column.defaultTo(0)),
})
  .generate({
    slug: (draft) => {
      steps.push("generate");
      return `${draft.title}-slug`.toLowerCase();
    },
  })
  .base() {
  comments = Association.hasMany(Comment, { inverse: (c) => c.ticket });

  beforeCreate(this: Model.Draft<this>) {
    steps.push(`beforeCreate:${this.slug}`);
    // the hook wins over the payload
    return this.patch({ status: "pending" });
  }
  beforeUpdate(this: Model.Draft<this>, { previous, changes }: Model.Update<this>) {
    steps.push(`beforeUpdate:${JSON.stringify(changes)}:${previous.title}:${this.title}`);
    if (changes.title === "boom") return Effect.fail(new Boom());
    if (changes.title === "patched") return this.patch({ status: "closed" });
    return;
  }
  validate(this: Model.Draft<this>, { previous, changes }: Model.Hook.Validate<this>) {
    steps.push(`validate:${this.status}:${previous === undefined ? "create" : JSON.stringify(changes)}`);
    return Effect.gen(function* () {
      const audit = yield* Audit;
      audit.log("validated");
    });
  }
  afterCreate({ tx }: Model.Hook.Context<this>) {
    steps.push(`afterCreate:${this.id}:${this.status}`);
    const record = Model.record<Ticket>(this);
    return Effect.gen(function* () {
      // `this` is over the transaction: a lazy load runs inside it
      const comments = yield* Effect.promise(async () => await record.comments);
      steps.push(`afterCreate:comments:${comments.length}`);
      void tx;
    });
  }
  afterUpdate({ previous, changes }: Model.Update<this>) {
    steps.push(`afterUpdate:${JSON.stringify(changes)}:${previous.title}->${this.title}`);
  }
  beforeDelete() {
    steps.push("beforeDelete");
    if (this.title === "keep") return Effect.fail(new Boom());
    return;
  }
  afterDelete() {
    steps.push(`afterDelete:${this.id}`);
  }
}

const seeded = () =>
  new FakeAdapter(
    {
      tickets: [{ id: 1, title: "first", slug: "first-slug", status: "open", touched: "x", counter: 0 }],
      comments: [{ id: 1, ticket_id: 1, body: "c" }],
    },
    { models: [Ticket, Comment] },
  );

const audit = Context.make(Audit, { log: (line) => steps.push(`audit:${line}`) });
const run = <A, E>(effect: Effect.Effect<A, E, any>) =>
  Effect.runPromise((effect as Effect.Effect<A, E, Audit>).pipe(Effect.provideService(Audit, Context.get(audit, Audit))));
const methods = (adapter: FakeAdapter) => adapter.calls.map((call) => call.method);

describe("the order of a write", () => {
  test("create: generation, beforeCreate, validate, the statement, afterCreate, all inside one transaction", async () => {
    steps.length = 0;
    const adapter = seeded();
    const ticket = await run(Ticket.on(adapter).create({ title: "New" }));
    expect(steps).toEqual([
      "generate",
      "beforeCreate:new-slug",
      "validate:pending:create",
      "audit:validated",
      "afterCreate:2:pending",
      "afterCreate:comments:0",
    ]);
    expect(methods(adapter)).toEqual(["begin", "insert", "select", "commit"]);
    // the patch won over the payload's default and reached the row
    expect(ticket.status).toBe("pending");
    expect(adapter.tables["tickets"]![1]).toMatchObject({ title: "New", slug: "new-slug", status: "pending", touched: "generated" });
  });

  test("update: changes are the request plus generation in beforeUpdate, fully resolved in validate and afterUpdate", async () => {
    steps.length = 0;
    const adapter = seeded();
    const ticket = (await Ticket.on(adapter).find(1))!;
    adapter.calls = [];
    const next = await run(ticket.update({ title: "patched", status: "open" }));
    expect(steps).toEqual([
      // request plus generation; `this` is previous with the changes applied
      'beforeUpdate:{"title":"patched","status":"open","touched":"generated"}:first:patched',
      // fully resolved: the patch merged over the request
      'validate:closed:{"title":"patched","status":"closed","touched":"generated"}',
      "audit:validated",
      // exactly what was written (a same-value column stays; a database-side change is absent)
      'afterUpdate:{"title":"patched","status":"closed","touched":"generated"}:first->patched',
    ]);
    expect(next.status).toBe("closed");
    expect(methods(adapter)).toEqual(["begin", "update", "commit"]);
  });

  test("a column the database changed is not in `changes`", async () => {
    steps.length = 0;
    // a stand-in for a trigger: the adapter bumps `counter` on every update
    const trigger: Adapter.Plugin = {
      name: "trigger",
      execute: (request, next) => {
        if (request.kind !== "update") return next(request);
        return (next(request) as unknown as Promise<readonly { [column: string]: unknown }[]>).then((rows) =>
          rows.map((row) => ({ ...row, counter: 99 })),
        ) as never;
      },
    };
    const adapter = new FakeAdapter(
      { tickets: [{ id: 1, title: "first", slug: "s", status: "open", touched: "x", counter: 0 }] },
      { plugins: [trigger] },
    );
    const ticket = (await Ticket.on(adapter).find(1))!;
    const next = await run(ticket.update({ title: "first" }));
    expect(next.counter).toBe(99);
    expect(steps.at(-1)).toBe('afterUpdate:{"title":"first","touched":"generated"}:first->first');
  });

  test("delete: beforeDelete, the statement, afterDelete", async () => {
    steps.length = 0;
    const adapter = seeded();
    const ticket = (await Ticket.on(adapter).find(1))!;
    adapter.calls = [];
    await run(ticket.delete());
    expect(steps).toEqual(["beforeDelete", "afterDelete:1"]);
    expect(methods(adapter)).toEqual(["begin", "delete", "commit"]);
    expect(adapter.tables["tickets"]).toEqual([]);
  });
});

describe("failures roll the write back", () => {
  test("a failing before-hook: the error in E, the transaction rolled back, no statement", async () => {
    steps.length = 0;
    const adapter = seeded();
    const ticket = (await Ticket.on(adapter).find(1))!;
    adapter.calls = [];
    await expect(run(ticket.update({ title: "boom" }))).rejects.toBeInstanceOf(Boom);
    expect(methods(adapter)).toEqual(["begin", "rollback"]);
    expect(adapter.tables["tickets"]![0]!["title"]).toBe("first");
    adapter.calls = [];
    await expect(run((await Ticket.on(adapter).find(1))!.update({ title: "keep" }).pipe(Effect.flatMap((t) => t.delete())))).rejects.toBeInstanceOf(
      Boom,
    );
    // the update committed, the delete rolled back and left the row
    expect(methods(adapter)).toEqual(["select", "begin", "update", "commit", "begin", "rollback"]);
    expect(adapter.tables["tickets"]).toHaveLength(1);
  });

  test("a failing after-hook rolls the statement back too", async () => {
    class Fragile extends Model.define("Fragile", "fragiles", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    }).base() {
      afterCreate() {
        return Effect.fail(new Boom());
      }
    }
    const adapter = new FakeAdapter({ fragiles: [] });
    await expect(Fragile.on(adapter).create({ name: "n" })).rejects.toBeInstanceOf(Boom);
    expect(methods(adapter)).toEqual(["begin", "insert", "rollback"]);
  });
});

describe("promise hooks", () => {
  class Noisy extends Model.define("Noisy", "noisies", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    name: Column.String,
  }).base() {
    async beforeCreate(this: Model.Draft<this>) {
      if (this.name === "reject") throw new Error("plain rejection");
      if (this.name === "passthrough") {
        // a failure the stack produced, rethrown: passes through as itself
        await Comment.on(stackAdapter).create({ ticketId: 1, body: 5 as never });
      }
      return this.patch({ name: `${this.name}!` });
    }
    async afterCreate({ tx }: Model.Hook.Context<this>) {
      if (this.name === "inside!") await Comment.on(tx).create({ ticketId: 1, body: "inside" });
      if (this.name === "escape!") await Comment.create({ ticketId: 1, body: "escaped" });
    }
  }
  const stackAdapter = new FakeAdapter({ comments: [] });

  test("a plain value or promise is a hook too; a rejection is a defect that still rolls back", async () => {
    const adapter = new FakeAdapter({ noisies: [], comments: [] });
    const noisy = await Noisy.on(adapter).create({ name: "hi" });
    expect(noisy.name).toBe("hi!");
    adapter.calls = [];
    const outcome = await Effect.runPromiseExit(
      Noisy.on(adapter).create({ name: "reject" }) as unknown as Effect.Effect<unknown, unknown, never>,
    );
    expect(outcome._tag).toBe("Failure");
    const rendered = JSON.stringify(outcome, (_key, value) => (value instanceof Error ? value.message : value));
    expect(rendered).toMatch(/plain rejection/);
    expect(rendered).toMatch(/Die/);
    expect(methods(adapter)).toEqual(["begin", "rollback"]);
  });

  test("a failure the stack produced and the hook rethrew passes through as itself", async () => {
    const adapter = new FakeAdapter({ noisies: [], comments: [] });
    await expect(Noisy.on(adapter).create({ name: "passthrough" })).rejects.toMatchObject({ _tag: "ValidationFailed", model: "Comment" });
    expect(methods(adapter)).toEqual(["begin", "rollback"]);
  });

  test("`.on(tx)` keeps a promise hook's writes inside the transaction; the bare static escapes to the configured adapter", async () => {
    const adapter = new FakeAdapter({ noisies: [], comments: [] });
    const elsewhere = new FakeAdapter({ comments: [] });
    configureAdapter(elsewhere);
    try {
      await Noisy.on(adapter).create({ name: "inside" });
      expect(methods(adapter)).toEqual(["begin", "insert", "insert", "commit"]);
      expect(adapter.tables["comments"]).toHaveLength(1);
      adapter.calls = [];
      await Noisy.on(adapter).create({ name: "escape" });
      expect(methods(adapter)).toEqual(["begin", "insert", "commit"]);
      expect(elsewhere.tables["comments"]).toHaveLength(1);
    } finally {
      configureAdapter(undefined);
    }
  });
});

describe("where hooks run and where they do not", () => {
  test("bulk verbs and upsert run no hooks; findOrCreateBy runs the create hooks only when it created", async () => {
    steps.length = 0;
    const adapter = new FakeAdapter(
      { tickets: [{ id: 1, title: "first", slug: "s", status: "open", touched: "x", counter: 0 }], comments: [] },
      { unique: { tickets: [["title"]] }, models: [Ticket, Comment] },
    );
    await Ticket.on(adapter).updateAll({ title: "bulk" });
    await Ticket.on(adapter).insertAll([{ title: "ins" }]);
    await Ticket.on(adapter).upsert({ id: 1, title: "up" });
    await Ticket.on(adapter).deleteAll();
    expect(steps.filter((step) => !step.startsWith("generate"))).toEqual([]);
    steps.length = 0;
    await run(Ticket.on(adapter).findOrCreateBy({ title: "fresh" }));
    expect(steps.some((step) => step.startsWith("beforeCreate"))).toBe(true);
    expect(steps.some((step) => step.startsWith("afterCreate"))).toBe(true);
    steps.length = 0;
    await run(Ticket.on(adapter).findOrCreateBy({ title: "fresh" }));
    expect(steps).toEqual([]);
  });

  test("the reflection surface lists the hooks a model declares", () => {
    expect([...Model.hooks(Ticket)].sort()).toEqual(
      ["afterCreate", "afterDelete", "afterUpdate", "beforeCreate", "beforeDelete", "beforeUpdate", "validate"].sort(),
    );
    expect([...Model.hooks(Comment)]).toEqual([]);
  });
});

describe("transactions", () => {
  test("a hooked write joins the enclosing transaction and opens one otherwise; a plain write opens none", async () => {
    const adapter = seeded();
    configureAdapter(adapter);
    try {
      await Orm.transaction(async (tx) => {
        await run(Ticket.on(tx).create({ title: "joined" }));
      });
      expect(methods(adapter)).toEqual(["begin", "insert", "select", "commit"]);
      adapter.calls = [];
      await Comment.on(adapter).create({ ticketId: 1, body: "plain" });
      expect(methods(adapter)).toEqual(["insert"]);
    } finally {
      configureAdapter(undefined);
    }
  });

  test("an adapter without begin refuses a hooked write before any round trip, naming the write and the cure", async () => {
    const adapter = seeded();
    Object.defineProperty(adapter, "begin", { value: undefined });
    await expect(run(Ticket.on(adapter).create({ title: "x" }))).rejects.toThrow(/create on Ticket.*hooks.*begin.*database-backed adapter/);
    expect(adapter.calls).toHaveLength(0);
  });

  test("the after-hook's `this` is over the transaction; the returned record is over the caller's adapter", async () => {
    steps.length = 0;
    const adapter = seeded();
    const ticket = await run(Ticket.on(adapter).create({ title: "two" }));
    // the hook's lazy load ran inside the transaction (between begin and commit)
    expect(methods(adapter)).toEqual(["begin", "insert", "select", "commit"]);
    adapter.calls = [];
    // the returned record loads over the caller's adapter, after the commit
    expect(await ticket.comments).toEqual([]);
    expect(methods(adapter)).toEqual(["select"]);
  });
});
