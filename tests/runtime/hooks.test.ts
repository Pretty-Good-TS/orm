import { describe, expect, test } from "vitest";
import { Context, Effect } from "effect";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";
import type Adapter from "../../src/query/Adapter.js";
import { driverTransaction, FakeAdapter } from "../helpers/FakeAdapter.js";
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
})
  .associations(
    (Base) =>
      class extends Base {
        ticket = Association.belongsTo(Ticket);
      },
  )
  .base() {}

class Ticket extends Model.define("Ticket", "tickets", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  title: Column.String,
  slug: Column.String,
  status: Column.Literal("open", "pending", "closed").pipe(Column.defaultTo("open")),
  touched: Column.String.pipe(Column.generate(() => "generated", { onUpdate: true })),
  counter: Column.Int32.pipe(Column.defaultTo(0)),
})
  .associations(
    (Base) =>
      class extends Base {
        comments = Association.hasMany(Comment, { inverse: (c) => c.ticket });
      },
  )
  .generate({
    slug: (draft) => {
      steps.push("generate");
      return `${draft.title}-slug`.toLowerCase();
    },
  })
  .hooks({
    beforeCreate: (draft) => {
      steps.push(`beforeCreate:${draft.slug}`);
      // the hook wins over the payload
      return draft.patch({ status: "pending" });
    },
    beforeUpdate: (draft, { previous, changes }) => {
      steps.push(`beforeUpdate:${JSON.stringify(changes)}:${previous.title}:${draft.title}`);
      if (changes.title === "boom") return Effect.fail(new Boom());
      if (changes.title === "patched") return draft.patch({ status: "closed" });
      return;
    },
    validate: (draft, { previous, changes }) => {
      steps.push(`validate:${draft.status}:${previous === undefined ? "create" : JSON.stringify(changes)}`);
      return Effect.gen(function* () {
        const audit = yield* Audit;
        audit.log("validated");
      });
    },
    // annotated: the body reaches the record's own has-many, which an
    // inferred return type would read while the heritage resolves
    afterCreate: (record, { tx }): Effect.Effect<void> => {
      steps.push(`afterCreate:${record.id}:${record.status}`);
      return Effect.gen(function* () {
        // the record is over the transaction: a lazy load runs inside it
        const comments = yield* Effect.promise(async () => await record.comments);
        steps.push(`afterCreate:comments:${comments.length}`);
        void tx;
      });
    },
    afterUpdate: (record, { previous, changes }) => {
      steps.push(`afterUpdate:${JSON.stringify(changes)}:${previous.title}->${record.title}`);
    },
    beforeDelete: (record) => {
      steps.push("beforeDelete");
      if (record.title === "keep") return Effect.fail(new Boom());
      return;
    },
    afterDelete: (record) => {
      steps.push(`afterDelete:${record.id}`);
    },
    afterCommit: (record, { previous, changes }) => {
      steps.push(`afterCommit:${record.id}:${previous === undefined ? "none" : `${previous.title}->${JSON.stringify(changes)}`}`);
      if (record.title === "late") return Effect.fail(new Boom());
      return;
    },
  })
  .base() {
  // a body method with a hook's name is a plain method: nothing calls it
  beforeCreate() {
    steps.push("never");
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
      "afterCommit:2:none",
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
      // after the commit, with the pair
      'afterCommit:1:first->{"title":"patched","status":"closed","touched":"generated"}',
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
    expect(steps.at(-2)).toBe('afterUpdate:{"title":"first","touched":"generated"}:first->first');
  });

  test("delete: beforeDelete, the statement, afterDelete", async () => {
    steps.length = 0;
    const adapter = seeded();
    const ticket = (await Ticket.on(adapter).find(1))!;
    adapter.calls = [];
    await run(ticket.delete());
    expect(steps).toEqual(["beforeDelete", "afterDelete:1", "afterCommit:1:none"]);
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
    })
      .hooks({ afterCreate: () => Effect.fail(new Boom()) })
      .base() {}
    const adapter = new FakeAdapter({ fragiles: [] });
    await expect(Fragile.on(adapter).create({ name: "n" })).rejects.toBeInstanceOf(Boom);
    expect(methods(adapter)).toEqual(["begin", "insert", "rollback"]);
  });
});

describe("promise hooks", () => {
  class Noisy extends Model.define("Noisy", "noisies", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    name: Column.String,
  })
    .hooks({
      beforeCreate: async (draft) => {
        if (draft.name === "reject") throw new Error("plain rejection");
        if (draft.name === "passthrough") {
          // a failure the stack produced, rethrown: passes through as itself
          await Comment.on(stackAdapter).create({ ticketId: 1, body: 5 as never });
        }
        return draft.patch({ name: `${draft.name}!` });
      },
      afterCreate: async (record, { tx }) => {
        if (record.name === "inside!") await Comment.on(tx).create({ ticketId: 1, body: "inside" });
        if (record.name === "escape!") await Comment.create({ ticketId: 1, body: "escaped" });
      },
    })
    .base() {}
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

describe("blocks in chain order", () => {
  const order: string[] = [];
  class Blocky extends Model.define("Blocky", "blockies", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    name: Column.String,
    tag: Column.Nullable(Column.String),
  })
    .hooks({
      beforeCreate: (draft) => {
        order.push(`one:${draft.name}:${draft.tag}`);
        return draft.patch({ tag: "one" });
      },
      afterCreate: () => {
        order.push("after:one");
      },
    })
    .hooks({
      beforeCreate: (draft) => {
        // sees the draft as the first block left it
        order.push(`two:${draft.name}:${draft.tag}`);
        return draft.patch({ name: `${draft.name}+two` });
      },
    })
    .hooks({
      afterCreate: () => {
        order.push("after:three");
      },
    })
    .base() {}

  test("before-hooks run in chain order, each seeing the previous block's patch; after-hooks likewise", async () => {
    order.length = 0;
    const adapter = new FakeAdapter({ blockies: [] });
    const made = await Blocky.on(adapter).create({ name: "n" });
    // a nullable column the payload left out is `undefined` on the draft
    expect(order).toEqual(["one:n:undefined", "two:n:one", "after:one", "after:three"]);
    expect(made.name).toBe("n+two");
    expect(made.tag).toBe("one");
  });

  test("validate runs every block and concatenates the issues into one ValidationFailed naming the host", async () => {
    class Checked extends Model.define("Checked", "checkeds", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      .hooks({
        validate: (draft) =>
          draft.name.length < 3
            ? Effect.fail(new Orm.ValidationFailed({ model: "elsewhere", issues: [{ path: ["name"], message: "too short" }] }))
            : undefined,
      })
      .hooks({
        validate: (draft) =>
          draft.name.includes(" ")
            ? Effect.fail(new Orm.ValidationFailed({ model: "Checked", issues: [{ path: ["name"], message: "has a space" }] }))
            : undefined,
      })
      .base() {}
    const adapter = new FakeAdapter({ checkeds: [] });
    await expect(Checked.on(adapter).create({ name: "a " })).rejects.toMatchObject({
      _tag: "ValidationFailed",
      // the runner names the host, whatever a block wrote
      model: "Checked",
      issues: [
        { path: ["name"], message: "too short" },
        { path: ["name"], message: "has a space" },
      ],
    });
    expect(methods(adapter)).toEqual(["begin", "rollback"]);
  });

  test("a failure of another kind in the first block stops the second", async () => {
    const seen: string[] = [];
    class Stopped extends Model.define("Stopped", "stoppeds", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      .hooks({
        validate: () => {
          seen.push("one");
          return Effect.fail(new Boom());
        },
      })
      .hooks({
        validate: () => {
          seen.push("two");
        },
      })
      .base() {}
    const adapter = new FakeAdapter({ stoppeds: [] });
    await expect(Stopped.on(adapter).create({ name: "x" })).rejects.toBeInstanceOf(Boom);
    expect(seen).toEqual(["one"]);
  });

  test("a body method named like a hook is inert, and a column may take a hook's name", async () => {
    steps.length = 0;
    const adapter = seeded();
    await run(Ticket.on(adapter).create({ title: "quiet" }));
    expect(steps).not.toContain("never");
    class Named extends Model.define("Named", "nameds", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      beforeCreate: Column.String,
    }).base() {}
    const made = await Named.on(new FakeAdapter({ nameds: [] })).create({ beforeCreate: "a column" });
    expect(made.beforeCreate).toBe("a column");
  });

  test("the step refuses a key that is not a hook name and a value that is not a function", () => {
    expect(() => Model.define("Bad", "bads", { id: Column.Int32 }).hooks({ beforeCreat: () => {} } as never)).toThrow(
      /"beforeCreat" is not a hook name/,
    );
    expect(() => Model.define("Bad", "bads", { id: Column.Int32 }).hooks({ beforeCreate: 1 } as never)).toThrow(
      /not a function/,
    );
  });
});

describe("afterCommit", () => {
  test("runs after the commit, outside the transaction; a failure fails the terminal while the row stays committed", async () => {
    steps.length = 0;
    const adapter = seeded();
    const outcome = run(Ticket.on(adapter).create({ title: "late" }));
    await expect(outcome).rejects.toBeInstanceOf(Boom);
    // the commit happened first, and the hook ran after it (no statement follows it)
    expect(methods(adapter)).toEqual(["begin", "insert", "select", "commit"]);
    expect(steps.at(-1)).toBe("afterCommit:2:none");
    expect(adapter.tables["tickets"]!.some((row) => row["title"] === "late")).toBe(true);
  });

  test("inside Orm.transaction it runs after the OUTER commit, and not at all when that rolls back", async () => {
    steps.length = 0;
    const adapter = seeded();
    configureAdapter(adapter);
    try {
      await Orm.transaction(async (tx) => {
        await run(Ticket.on(tx).create({ title: "joined" }));
        // the inner write committed nothing yet: no afterCommit so far
        expect(steps.at(-1)).toBe("afterCreate:comments:0");
        expect(methods(adapter)).toEqual(["begin", "insert", "select"]);
      });
      expect(methods(adapter)).toEqual(["begin", "insert", "select", "commit"]);
      expect(steps.at(-1)).toBe("afterCommit:2:none");
      steps.length = 0;
      adapter.calls = [];
      await expect(
        Orm.transaction(async (tx) => {
          await run(Ticket.on(tx).create({ title: "doomed" }));
          throw new Error("abort");
        }),
      ).rejects.toThrow(/abort/);
      expect(methods(adapter)).toEqual(["begin", "insert", "select", "rollback"]);
      expect(steps.some((step) => step.startsWith("afterCommit"))).toBe(false);
    } finally {
      configureAdapter(undefined);
    }
  });

  test("an Effect write inside afterCommit runs over the adapter the transaction was opened over", async () => {
    const adapter = new FakeAdapter({ quiets: [], comments: [] });
    class Quiet extends Model.define("Quiet", "quiets", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      // no `.on`: the Effect lane's ambient adapter is the one the write ran over
      .hooks({ afterCommit: () => Effect.asVoid(Comment.create({ ticketId: 1, body: "after" })) })
      .base() {}
    await Quiet.on(adapter).create({ name: "q" });
    expect(methods(adapter)).toEqual(["begin", "insert", "commit", "insert"]);
    expect(adapter.tables["comments"]).toHaveLength(1);
  });

  test("the delete subject and the update's `previous` load after the enclosing transaction committed", async () => {
    const loads: number[] = [];
    class Remark extends Model.define("Remark", "remarks", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      postId: Column.Int32.pipe(Column.foreignKey(() => Post)),
    })
      .associations(
        (Base) =>
          class extends Base {
            post = Association.belongsTo(Post);
          },
      )
      .base() {}
    class Post extends Model.define("Post", "posts", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      title: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            remarks = Association.hasMany(Remark, { inverse: (r) => r.post });
          },
      )
      .hooks({
        afterCommit: async (record, { previous }) => {
          loads.push((await (previous ?? record).remarks).length);
        },
      })
      .base() {}
    const adapter = new FakeAdapter(
      { posts: [{ id: 1, title: "first" }], remarks: [{ id: 1, post_id: 1 }] },
      { models: [Post, Remark] },
    );
    configureAdapter(adapter);
    try {
      await Orm.transaction(async (tx) => {
        const post = (await Post.on(tx).find(1))!;
        const next = await post.update({ title: "renamed" });
        await next.delete();
      });
      expect(loads).toEqual([1, 1]);
    } finally {
      configureAdapter(undefined);
    }
  });

  test("every queued entry runs even when an earlier one fails; the terminal fails with the first failure", async () => {
    const seen: string[] = [];
    class First extends Model.define("First", "firsts", { id: Column.Int32.pipe(Column.primaryKey, Column.generated) })
      .hooks({
        afterCommit: () => {
          seen.push("first");
          return Effect.fail(new Boom());
        },
      })
      .base() {}
    class Second extends Model.define("Second", "seconds", { id: Column.Int32.pipe(Column.primaryKey, Column.generated) })
      .hooks({ afterCommit: () => void seen.push("second") })
      .base() {}
    const adapter = new FakeAdapter({ firsts: [], seconds: [] });
    configureAdapter(adapter);
    try {
      await expect(
        Orm.transaction(async (tx) => {
          await First.on(tx).create({});
          await Second.on(tx).create({});
        }),
      ).rejects.toBeInstanceOf(Boom);
      expect(seen).toEqual(["first", "second"]);
    } finally {
      configureAdapter(undefined);
    }
  });

  test("inside a driver transaction the ORM did not open, a write with afterCommit is refused naming the cure", async () => {
    const raw = driverTransaction(seeded());
    await expect(run(Ticket.on(raw).create({ title: "raw" }))).rejects.toThrow(/afterCommit.*Orm\.transaction/);
    // refused before any statement: a blind transaction cannot undo a partial write
    expect(raw.calls.filter((call) => call.method === "insert")).toHaveLength(0);
  });

  test("an entry set to undefined is absent", async () => {
    const seen: string[] = [];
    class Maybe extends Model.define("Maybe", "maybes", { id: Column.Int32.pipe(Column.primaryKey, Column.generated) })
      .hooks({ afterCommit: undefined, afterCreate: () => void seen.push("created") })
      .base() {}
    const adapter = new FakeAdapter({ maybes: [] });
    await Maybe.on(adapter).create({});
    expect(seen).toEqual(["created"]);
    expect(Model.hooks(Maybe).has("afterCommit")).toBe(false);
  });

  test("the reflection surface lists it", () => {
    expect(Model.hooks(Ticket).has("afterCommit")).toBe(true);
  });

  test("a model whose only hook is afterCommit still writes transactionally", async () => {
    const seen: string[] = [];
    class Quiet extends Model.define("Quiet", "quiets", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      .hooks({ afterCommit: (record) => void seen.push(record.name) })
      .base() {}
    const adapter = new FakeAdapter({ quiets: [] });
    await Quiet.on(adapter).create({ name: "q" });
    expect(methods(adapter)).toEqual(["begin", "insert", "commit"]);
    expect(seen).toEqual(["q"]);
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
      ["afterCommit", "afterCreate", "afterDelete", "afterUpdate", "beforeCreate", "beforeDelete", "beforeUpdate", "validate"].sort(),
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
