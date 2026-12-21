import { describe, expectTypeOf, test } from "vitest";
import { Context, Effect } from "effect";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import type Orm from "../../src/Orm.js";

// Hooks as a chain step (traits.md "Hooks: a chain step, on models and
// traits"): `.hooks({...})` blocks, repeatable, each typed over the chain's
// columns and associations, the draft or record as the first argument
// and the context object second; patches that keep their literals and
// fold into the result's narrowing; E and R unioned across the blocks
// onto every terminal.

type ErrorOf<T> = T extends Orm.EffectPromise<any, infer E, any> ? E : never;
type RequirementsOf<T> = T extends Orm.EffectPromise<any, any, infer R> ? R : never;

class Boom extends Error {
  readonly _tag = "Boom";
}
class Reopened extends Error {
  readonly _tag = "Reopened";
}
class Committed extends Error {
  readonly _tag = "Committed";
}
class Audit extends Context.Service<Audit, { readonly log: (line: string) => void }>()("test/Audit") {}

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
  createdAt: Column.createdAt,
  updatedAt: Column.updatedAt,
})
  .associations(
    (Base) =>
      class extends Base {
        comments = Association.hasMany(Comment, { inverse: (c) => c.ticket });
      },
  )
  .generate({ slug: (draft) => draft.title.toLowerCase() })
  .hooks({
    beforeCreate: (draft, { tx }) => {
      // the draft: generated and defaulted columns possibly undefined, the rest present
      const id: number | undefined = draft.id;
      const status: "open" | "pending" | "closed" | undefined = draft.status;
      const title: string = draft.title;
      const adapter: Orm.DefaultAdapter = tx;
      void id;
      void status;
      void title;
      void adapter;
      // @ts-expect-error a draft has no row: nothing to load
      void Model.record<Ticket>(draft);
      // the patch keeps its literals
      const patch = draft.patch({ status: "pending" });
      expectTypeOf(patch).toEqualTypeOf<{ readonly status: "pending" }>();
      return patch;
    },
    beforeUpdate: (draft, { previous, changes }) => {
      // the columns of `previous` and the change set read exactly
      const was: "open" | "pending" | "closed" = previous.status;
      const becomes: "open" | "pending" | "closed" | undefined = changes.status;
      // changes never carries the id (its slot is `never`, so the read is `undefined`)
      const id: undefined = changes.id;
      void id;
      void was;
      void becomes;
      void draft.title;
      if (previous.status === "closed" && changes.status === "open") return Effect.fail(new Reopened());
      return;
    },
    validate: (draft, context) => {
      void draft;
      void context;
      return Effect.gen(function* () {
        const audit = yield* Audit;
        audit.log("validated");
      });
    },
    afterCreate: (record, { tx }) => {
      // the record over the transaction: its handles load, through the step's members
      void record.comments.count();
      void tx;
      return record.title === "boom" ? Effect.fail(new Boom()) : Effect.void;
    },
    afterUpdate: (record, { previous, changes, tx }) => {
      void record.id;
      void previous.id;
      void changes.title;
      void tx;
    },
    beforeDelete: (record, { tx }) => {
      void record.id;
      void tx;
      return Effect.fail(new Boom());
    },
    afterDelete: (record, { tx }) => {
      void record.id;
      void tx;
    },
    afterCommit: (record, context) => {
      // after the transaction: the record, the update pair when there is one, no `tx`
      void record.title;
      if (context.previous) {
        void context.changes.title;
        void context.previous.title;
      }
      // @ts-expect-error there is no transaction after the commit
      void context.tx;
      return Effect.fail(new Committed());
    },
  })
  .base() {
  // a body method with a hook's name is a plain method now; nothing calls it
  beforeCreate() {
    return "plain";
  }
}

describe("the contexts, read where the instance type is concrete", () => {
  test("previous is the accepting record, changes the resolved change set", () => {
    expectTypeOf<Model.Update<Ticket>["previous"]["status"]>().toEqualTypeOf<Ticket["status"]>();
    expectTypeOf<Model.Update<Ticket>["changes"]["status"]>().toEqualTypeOf<"open" | "pending" | "closed" | undefined>();
    expectTypeOf<Model.Update<Ticket>["changes"]["id"]>().toEqualTypeOf<undefined>();
    // `if (previous)` narrows to the update arm, on the context object
    const context = null as unknown as Model.Hook.Validate<Ticket>;
    if (context.previous) {
      expectTypeOf(context.changes.title).toEqualTypeOf<string | undefined>();
      expectTypeOf(context.previous.comments).not.toBeUndefined();
    } else {
      expectTypeOf(context.changes).toEqualTypeOf<undefined>();
    }
    expectTypeOf<Model.Update<Ticket>["tx"]>().toEqualTypeOf<Orm.DefaultAdapter>();
    expectTypeOf<Model.Draft<Ticket>["id"]>().toEqualTypeOf<Ticket["id"] | undefined>();
    expectTypeOf<Model.Draft<Ticket>["title"]>().toEqualTypeOf<Ticket["title"]>();
  });

  test("a block typed outside the chain contributes nothing to E and R, like a promise hook", () => {
    const block: Model.HookBlock<Ticket> = {
      beforeCreate: (draft) => draft.patch({ status: "open" }),
      afterCreate: () => Effect.fail(new Boom()),
    };
    class Annotated extends Model.define("Annotated", "annotateds", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      title: Column.String,
      slug: Column.String,
      status: Column.Literal("open", "pending", "closed").pipe(Column.defaultTo("open")),
      createdAt: Column.createdAt,
      updatedAt: Column.updatedAt,
    })
      .hooks(block as never)
      .hooks({ afterCreate: () => Effect.fail(new Reopened()) })
      .base() {}
    const created = Annotated.create({ title: "t", slug: "s" });
    // the annotated block's wide outcome reads as `any` E: dropped, never poisoning the union
    expectTypeOf<ErrorOf<typeof created>>().toEqualTypeOf<Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | Reopened>();
    // a block whose members are optional still contributes: the reader sees through the `?`
    const optional = { afterCreate: (() => Effect.fail(new Boom())) as (() => Effect.Effect<void, Boom>) | undefined };
    class Optional extends Model.define("Optional", "optionals", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    })
      .hooks(optional)
      .base() {}
    expectTypeOf<ErrorOf<ReturnType<typeof Optional.create<typeof Optional, {}>>>>().toEqualTypeOf<
      Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | Boom
    >();
  });
});

describe("E and R thread from the blocks", () => {
  test("create carries the create hooks' E and R; update adds StaleRecord and the update hooks'; delete the delete hooks'", async () => {
    const created = Ticket.create({ title: "t" });
    expectTypeOf<ErrorOf<typeof created>>().toEqualTypeOf<
      Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | Boom | Committed
    >();
    expectTypeOf<RequirementsOf<typeof created>>().toEqualTypeOf<Orm.Adapter | Audit>();
    const ticket = (await Ticket.first())!;
    const updated = ticket.update({ title: "u" });
    expectTypeOf<ErrorOf<typeof updated>>().toEqualTypeOf<
      Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | Orm.StaleRecord | Reopened | Committed
    >();
    expectTypeOf<RequirementsOf<typeof updated>>().toEqualTypeOf<Audit>();
    const deleted = ticket.delete();
    expectTypeOf<ErrorOf<typeof deleted>>().toEqualTypeOf<Orm.Failure | Orm.StaleRecord | Boom | Committed>();
    expectTypeOf<RequirementsOf<typeof deleted>>().toEqualTypeOf<never>();
  });

  test("E and R union across two blocks", () => {
    class Second extends Error {
      readonly _tag = "Second";
    }
    class Log extends Context.Service<Log, { readonly write: (line: string) => void }>()("test/Log") {}
    class Twice extends Model.define("Twice", "twices", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      .hooks({ beforeCreate: () => Effect.fail(new Boom()) })
      .hooks({
        afterCreate: () =>
          Effect.gen(function* () {
            const log = yield* Log;
            log.write("created");
            return yield* Effect.fail(new Second());
          }),
      })
      .base() {}
    const created = Twice.create({ name: "n" });
    expectTypeOf<ErrorOf<typeof created>>().toEqualTypeOf<
      Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | Boom | Second
    >();
    expectTypeOf<RequirementsOf<typeof created>>().toEqualTypeOf<Orm.Adapter | Log>();
  });

  test("bulk verbs carry no hook E or R", () => {
    expectTypeOf<ErrorOf<ReturnType<typeof Ticket.updateAll<typeof Ticket, { title: "x" }>>>>().toEqualTypeOf<
      Orm.Failure | Orm.ValidationFailed
    >();
    expectTypeOf(Ticket.deleteAll()).toEqualTypeOf<Orm.EffectPromise<number, Orm.Failure>>();
    const inserted = Ticket.insertAll([{ title: "a" }]);
    expectTypeOf<ErrorOf<typeof inserted>>().toEqualTypeOf<Orm.Failure | Orm.ValidationFailed>();
    expectTypeOf<RequirementsOf<typeof inserted>>().toEqualTypeOf<Orm.Adapter>();
    // upsert runs no hooks
    const upserted = Ticket.upsert({ id: 1, title: "a" });
    expectTypeOf<ErrorOf<typeof upserted>>().toEqualTypeOf<Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed>();
    // findOrCreateBy runs the create hooks on its create path
    const found = Ticket.findOrCreateBy({ title: "a" });
    expectTypeOf<ErrorOf<typeof found>>().toEqualTypeOf<Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | Boom | Committed>();
    expectTypeOf<RequirementsOf<typeof found>>().toEqualTypeOf<Orm.Adapter | Audit>();
  });
});

describe("the block's shape", () => {
  test("a wrong signature, a misspelled name and a bare literal return are refused", () => {
    // one chain per refusal: a refused argument leaves the next call unchecked
    const wrong = () =>
      Model.define("Wrong", "wrongs", {
        id: Column.Int32.pipe(Column.primaryKey, Column.generated),
        status: Column.Literal("open", "closed"),
      });
    void wrong().hooks({
      // @ts-expect-error the context is one object, not a number
      beforeCreate: (draft, count: number) => {
        void draft;
        void count;
      },
    });
    // a bare object literal keeps its literal through the contextual return type
    void wrong().hooks({ beforeUpdate: () => ({ status: "closed" }) });
    void wrong().hooks({
      // @ts-expect-error a value outside the column's union is refused
      beforeUpdate: () => ({ status: "nope" }),
    });
    void wrong().hooks({
      // @ts-expect-error a patch may not name a database-generated column
      beforeCreate: (draft) => draft.patch({ id: 2 }),
    });
    void wrong().hooks({
      // @ts-expect-error a misspelled hook name is refused, not an inert member
      beforeCreat: () => {},
    });
    void Model.define("Right", "rights", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      status: Column.Literal("open", "closed"),
    })
      .hooks({
        beforeUpdate: () => ({ status: "closed" }) as const,
        beforeCreate: async (draft) => draft.patch({ status: "open" }),
        validate: () => {},
      })
      .base();
  });

  test("a promise hook contributes nothing to E or R", () => {
    class Quiet extends Model.define("Quiet", "quiets", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      .hooks({
        beforeCreate: async (draft) => {
          await Promise.resolve();
          return draft.patch({ name: "quiet" });
        },
        afterCreate: async () => {
          await Promise.resolve();
        },
      })
      .base() {}
    const pending = Quiet.create({ name: "n" });
    expectTypeOf<ErrorOf<typeof pending>>().toEqualTypeOf<Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed>();
    expectTypeOf<RequirementsOf<typeof pending>>().toEqualTypeOf<Orm.Adapter>();
  });

  test("a block sees the members the step declared, and the step cannot follow a free step", () => {
    void Model.define("Ordered", "ordereds", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      ticketId: Column.Int32.pipe(Column.foreignKey(() => Ticket)),
    })
      .associations(
        (Base) =>
          class extends Base {
            ticket = Association.belongsTo(Ticket);
          },
      )
      .hooks({ afterCreate: (record) => void record.ticket.query })
      // @ts-expect-error the fixed steps precede the free ones: no `.associations` after `.hooks`
      .associations((Base) => class extends Base {});
  });

  test("a member overriding a base member needs `override` (noImplicitOverride is on)", () => {
    // `toJSON` is typed on records, not on the base instance, so the pin is
    // a model subclass over a body method; a trait method on the host is
    // the case the flag exists for (traits.md "Collisions")
    class Base extends Model.define("Overrides", "overrides", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    }).base() {
      label() {
        return "base";
      }
    }
    class Unmarked extends Base {
      // @ts-expect-error `label` is a base member: `override` is required
      label() {
        return "sub";
      }
    }
    class Marked extends Base {
      override label() {
        return `${super.label()}!`;
      }
    }
    void Unmarked;
    void Marked;
  });

  test("a column may take a hook's name: nothing is discovered by name", () => {
    void Model.define("Named", "nameds", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      beforeCreate: Column.String,
    }).base();
  });
});

describe("patch-aware narrowing", () => {
  class Plain extends Model.define("Plain", "plains", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    status: Column.Literal("open", "pending", "closed"),
    title: Column.String,
  }).base() {}

  class Always extends Model.define("Always", "always", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    status: Column.Literal("open", "pending", "closed"),
    title: Column.String,
  })
    .hooks({
      beforeCreate: (draft) => draft.patch({ status: "pending" }),
      beforeUpdate: (draft) => draft.patch({ status: "closed" }),
    })
    .base() {}

  class MaybeVoid extends Model.define("MaybeVoid", "maybe_voids", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    status: Column.Literal("open", "pending", "closed"),
    title: Column.String,
  })
    .hooks({
      beforeCreate: (draft) => {
        if (draft.title === "x") return draft.patch({ status: "pending" });
        return;
      },
    })
    .base() {}

  class MaybeOptional extends Model.define("MaybeOptional", "maybe_optionals", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    status: Column.Literal("open", "pending", "closed"),
    title: Column.String,
  })
    .hooks({
      beforeCreate: (draft): { status?: "pending" } => (draft.title === "x" ? { status: "pending" } : {}),
    })
    .base() {}

  class Untyped extends Model.define("Untyped", "untypeds", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    status: Column.Literal("open", "pending", "closed"),
    title: Column.String,
  })
    .hooks({
      beforeCreate: async (): Promise<any> => ({}),
    })
    .base() {}

  // two blocks: a column one block always sets reads as may-set across the
  // pair (the fold is the union of the blocks' patches), still sound
  class TwoBlocks extends Model.define("TwoBlocks", "two_blocks", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    status: Column.Literal("open", "pending", "closed"),
    title: Column.String,
  })
    .hooks({ beforeCreate: (draft) => draft.patch({ status: "pending" }) })
    .hooks({ beforeCreate: (draft) => draft.patch({ title: "t2" }) })
    .base() {}

  test("no hook: the payload literal; always-set: the patch's type; may-set: payload or kept narrowing, unioned with the patch's", async () => {
    const plain = await Plain.create({ status: "open", title: "t" });
    expectTypeOf(plain.status).toEqualTypeOf<Column.Branded<"open", "text">>();
    const always = await Always.create({ status: "open", title: "t" });
    expectTypeOf(always.status).toEqualTypeOf<Column.Branded<"pending", "text">>();
    expectTypeOf(always.title).toEqualTypeOf<Column.Branded<"t", "text">>();
    const alwaysUpdated = await always.update({ status: "open" });
    expectTypeOf(alwaysUpdated.status).toEqualTypeOf<Column.Branded<"closed", "text">>();
    const maybeVoid = await MaybeVoid.create({ status: "open", title: "t" });
    expectTypeOf(maybeVoid.status).toEqualTypeOf<Column.Branded<"open" | "pending", "text">>();
    const unnamed = await MaybeVoid.create({ status: "closed", title: "t" }).then((t) => t.update({ title: "u" }));
    // update on MaybeVoid has no beforeUpdate: the kept narrowing stays
    expectTypeOf(unnamed.status).toEqualTypeOf<Column.Branded<"closed" | "pending", "text">>();
    const maybeOptional = await MaybeOptional.create({ status: "open", title: "t" });
    expectTypeOf(maybeOptional.status).toEqualTypeOf<Column.Branded<"open" | "pending", "text">>();
    // a column the payload did not name under a may-set patch: the column's own type unioned with the patch's
    const relation = await MaybeVoid.where({ status: "closed" }).create({ title: "t" });
    expectTypeOf(relation.status).toEqualTypeOf<Column.Branded<"closed" | "pending", "text">>();
    // an untyped patch may set anything: no narrowing survives
    const untyped = await Untyped.create({ status: "open", title: "t" });
    expectTypeOf(untyped.status).toEqualTypeOf<Column.Branded<"open" | "pending" | "closed", "text">>();
    expectTypeOf(untyped.title).toEqualTypeOf<Column.Branded<string, "text">>();
    const two = await TwoBlocks.create({ status: "open", title: "t" });
    expectTypeOf(two.status).toEqualTypeOf<Column.Branded<"open" | "pending", "text">>();
    expectTypeOf(two.title).toEqualTypeOf<Column.Branded<"t" | "t2", "text">>();
  });
});

describe("the parent side", () => {
  // From a parent's chain body, an eager reference to the child class or
  // to the parent's own has-many cycles: the child's heritage names the
  // parent, and an inferred return type is read while the parent's base
  // resolves. The cures: annotate the hook's return type (the body is then
  // checked after every base resolved), or a promise hook with a statement
  // body. The child-to-parent direction needs neither (below).
  class Reply extends Model.define("Reply", "replies", {
    id: Column.Int32.pipe(Column.generated),
    threadId: Column.Int32.pipe(Column.foreignKey(() => Thread)),
    body: Column.String,
  })
    .associations(
      (Base) =>
        class extends Base {
          thread = Association.belongsTo(Thread);
        },
    )
    .base() {}

  class Thread extends Model.define("Thread", "threads", {
    id: Column.Int32.pipe(Column.generated),
    title: Column.String,
  })
    .associations(
      (Base) =>
        class extends Base {
          replies = Association.hasMany(Reply, { inverse: (r) => r.thread });
        },
    )
    .hooks({
      afterCreate: (thread, { tx }): Effect.Effect<void, Orm.WriteError, Orm.Adapter> =>
        Effect.gen(function* () {
          yield* Reply.on(tx).create({ threadId: thread.id, body: "welcome" });
          const replies = yield* Effect.promise(async () => await thread.replies);
          void replies;
        }),
      afterUpdate: async (thread, { tx }) => {
        await Reply.on(tx).where({ threadId: thread.id }).updateAll({ body: "edited" });
      },
    })
    .base() {}

  test("the annotated hook's E and R reach the terminal", () => {
    expectTypeOf<ErrorOf<ReturnType<typeof Thread.create<typeof Thread, { title: "t" }>>>>().toEqualTypeOf<
      Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | Orm.StaleRecord
    >();
    expectTypeOf<RequirementsOf<ReturnType<typeof Thread.create<typeof Thread, { title: "t" }>>>>().toEqualTypeOf<Orm.Adapter>();
  });

  test("the unannotated form is the cycle", () => {
    // @ts-expect-error TS2506: the child class is read while this base resolves
    class Loud extends Model.define("Loud", "louds", {
      id: Column.Int32.pipe(Column.generated),
    })
      .associations(
        (Base) =>
          class extends Base {
            // @ts-expect-error TS7022: referenced in its own initializer through the hook below
            echoes = Association.hasMany(Echo, { inverse: (e) => e.loud });
          },
      )
      .hooks({
        // @ts-expect-error the child's statics are resolved through its base, which names Loud
        afterCreate: (loud, { tx }) => Effect.asVoid(Echo.on(tx).create({ loudId: loud.id })),
      })
      .base() {}
    // @ts-expect-error TS2506: Echo's base names Loud, whose base is reading Echo
    class Echo extends Model.define("Echo", "echoes", {
      id: Column.Int32.pipe(Column.generated),
      // @ts-expect-error TS7024: the thunk's return is read while Loud's base resolves
      loudId: Column.Int32.pipe(Column.foreignKey(() => Loud)),
    })
      .associations(
        (Base) =>
          class extends Base {
            loud = Association.belongsTo(Loud);
          },
      )
      .base() {}
    void Loud;
    void Echo;
  });
});

describe("the counter-cache shape", () => {
  // a child's chain block updating its parent through the parent record
  // and through a bulk update (refs-by-name.test-d.ts pins the reads)
  class Bookable extends Model.define("Bookable", "bookables", {
    id: Column.Int32.pipe(Column.generated),
    bookingsCount: Column.Int32,
  })
    .associations(
      (Base) =>
        class extends Base {
          bookings = Association.hasMany(Booking, { inverse: (b) => b.bookable });
        },
    )
    .base() {}

  class Booking extends Model.define("Booking", "bookings", {
    id: Column.Int32.pipe(Column.generated),
    bookableId: Column.Int32.pipe(Column.foreignKey(() => Bookable)),
  })
    .associations(
      (Base) =>
        class extends Base {
          bookable = Association.belongsTo(Bookable);
        },
    )
    .hooks({
      // in return position, so the calls resolve while the heritage does
      afterCreate: (record, { tx }) =>
        Effect.promise(async () =>
          (await record.bookable)
            .update({ bookingsCount: 1 })
            .then(() => Bookable.on(tx).where({ id: record.bookableId }).updateAll({ bookingsCount: 0 }))
            .then(() => undefined),
        ),
    })
    .base() {}

  test("compiles", () => {
    expectTypeOf(Booking.create).toBeFunction();
  });
});
