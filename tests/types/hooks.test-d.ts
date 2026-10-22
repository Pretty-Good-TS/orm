import { describe, expectTypeOf, test } from "vitest";
import { Context, Effect } from "effect";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import type Orm from "../../src/Orm.js";

// Hooks (writes.md §6): instance methods by reserved name, `this` retyped
// as a draft where no row exists yet, one context object per hook, patches
// that keep their literals and fold into the result's narrowing, and E and
// R read off the instance type onto every terminal.

type ErrorOf<T> = T extends Orm.EffectPromise<any, infer E, any> ? E : never;
type RequirementsOf<T> = T extends Orm.EffectPromise<any, any, infer R> ? R : never;

class Boom extends Error {
  readonly _tag = "Boom";
}
class Reopened extends Error {
  readonly _tag = "Reopened";
}
class Audit extends Context.Service<Audit, { readonly log: (line: string) => void }>()("test/Audit") {}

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
  createdAt: Column.createdAt,
  updatedAt: Column.updatedAt,
})
  .generate({ slug: (draft) => draft.title.toLowerCase() })
  .base() {
  comments = Association.hasMany(Comment, { inverse: (c) => c.ticket });

  beforeCreate(this: Model.Draft<this>, { tx }: Model.Hook.Context<this>) {
    // the draft: generated and defaulted columns possibly undefined, the rest present
    const id: number | undefined = this.id;
    const status: "open" | "pending" | "closed" | undefined = this.status;
    const title: string = this.title;
    const adapter: Orm.DefaultAdapter = tx;
    void id;
    void status;
    void title;
    void adapter;
    // @ts-expect-error a draft has no row: nothing to load
    void Model.record<Ticket>(this);
    // the patch keeps its literals
    const patch = this.patch({ status: "pending" });
    expectTypeOf(patch).toEqualTypeOf<{ readonly status: "pending" }>();
    return patch;
  }

  beforeUpdate(this: Model.Draft<this>, { previous, changes }: Model.Update<this>) {
    // the columns of `previous` and the change set read exactly through `this`
    const was: "open" | "pending" | "closed" = previous.status;
    const becomes: "open" | "pending" | "closed" | undefined = changes.status;
    // changes never carries the id (its slot is `never`, so the read is `undefined`)
    const id: undefined = changes.id;
    void id;
    void was;
    void becomes;
    if (previous.status === "closed" && changes.status === "open") return Effect.fail(new Reopened());
    return;
  }

  validate(this: Model.Draft<this>, context: Model.Hook.Validate<this>) {
    void context;
    return Effect.gen(function* () {
      const audit = yield* Audit;
      audit.log("validated");
    });
  }

  afterCreate({ tx }: Model.Hook.Context<this>) {
    // `this` is the created record: named as the class, its handles load
    const record = Model.record<Ticket>(this);
    void record.comments.count();
    void tx;
    return this.title === "boom" ? Effect.fail(new Boom()) : Effect.void;
  }

  afterUpdate({ previous, changes, tx }: Model.Update<this>) {
    void previous.id;
    void changes.title;
    void tx;
  }

  beforeDelete({ tx }: Model.Hook.Context<this>) {
    void tx;
    return Effect.fail(new Boom());
  }

  afterDelete({ tx }: Model.Hook.Context<this>) {
    void tx;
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
});

describe("E and R thread from the instance type", () => {
  test("create carries the create hooks' E and R; update adds StaleRecord and the update hooks'; delete the delete hooks'", async () => {
    const created = Ticket.create({ title: "t" });
    expectTypeOf<ErrorOf<typeof created>>().toEqualTypeOf<
      Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | Boom
    >();
    expectTypeOf<RequirementsOf<typeof created>>().toEqualTypeOf<Orm.Adapter | Audit>();
    const ticket = (await Ticket.first())!;
    const updated = ticket.update({ title: "u" });
    expectTypeOf<ErrorOf<typeof updated>>().toEqualTypeOf<
      Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | Orm.StaleRecord | Reopened
    >();
    expectTypeOf<RequirementsOf<typeof updated>>().toEqualTypeOf<Audit>();
    const deleted = ticket.delete();
    expectTypeOf<ErrorOf<typeof deleted>>().toEqualTypeOf<Orm.Failure | Orm.StaleRecord | Boom>();
    expectTypeOf<RequirementsOf<typeof deleted>>().toEqualTypeOf<never>();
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
    expectTypeOf<ErrorOf<typeof found>>().toEqualTypeOf<Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | Boom>();
    expectTypeOf<RequirementsOf<typeof found>>().toEqualTypeOf<Orm.Adapter | Audit>();
  });
});

describe("hook signatures", () => {
  test("a wrong signature is refused by the base declaration; a bare literal return fails the patch type", () => {
    class Wrong extends Model.define("Wrong", "wrongs", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      status: Column.Literal("open", "closed"),
    }).base() {
      // @ts-expect-error the context is one object, not a number
      beforeCreate(this: Model.Draft<this>, count: number) {
        void count;
      }
      // @ts-expect-error a bare object infers `string`, which is not a status
      beforeUpdate(this: Model.Draft<this>) {
        return { status: "closed" };
      }
      helper(this: Model.Draft<this>) {
        // @ts-expect-error a patch may not name a database-generated column
        return this.patch({ id: 2 });
      }
    }
    class Right extends Model.define("Right", "rights", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      status: Column.Literal("open", "closed"),
    }).base() {
      beforeUpdate(this: Model.Draft<this>) {
        return { status: "closed" } as const;
      }
      async beforeCreate(this: Model.Draft<this>) {
        return this.patch({ status: "open" });
      }
      validate() {}
    }
    void Wrong;
    void Right;
  });

  test("a promise hook contributes nothing to E or R", () => {
    class Quiet extends Model.define("Quiet", "quiets", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    }).base() {
      async beforeCreate(this: Model.Draft<this>) {
        await Promise.resolve();
        return this.patch({ name: "quiet" });
      }
      async afterCreate() {
        await Promise.resolve();
      }
    }
    const pending = Quiet.create({ name: "n" });
    expectTypeOf<ErrorOf<typeof pending>>().toEqualTypeOf<Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed>();
    expectTypeOf<RequirementsOf<typeof pending>>().toEqualTypeOf<Orm.Adapter>();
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
  }).base() {
    beforeCreate(this: Model.Draft<this>) {
      return this.patch({ status: "pending" });
    }
    beforeUpdate(this: Model.Draft<this>) {
      return this.patch({ status: "closed" });
    }
  }

  class MaybeVoid extends Model.define("MaybeVoid", "maybe_voids", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    status: Column.Literal("open", "pending", "closed"),
    title: Column.String,
  }).base() {
    beforeCreate(this: Model.Draft<this>) {
      if (this.title === "x") return this.patch({ status: "pending" });
      return;
    }
  }

  class MaybeOptional extends Model.define("MaybeOptional", "maybe_optionals", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    status: Column.Literal("open", "pending", "closed"),
    title: Column.String,
  }).base() {
    beforeCreate(this: Model.Draft<this>): { status?: "pending" } {
      return this.title === "x" ? { status: "pending" } : {};
    }
  }

  class Untyped extends Model.define("Untyped", "untypeds", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    status: Column.Literal("open", "pending", "closed"),
    title: Column.String,
  }).base() {
    async beforeCreate(this: Model.Draft<this>): Promise<any> {
      return {};
    }
  }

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
  });
});
