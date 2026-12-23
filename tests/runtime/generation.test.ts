import { describe, expect, test } from "vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Write from "../../src/model/Write.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

// App-side generation (writes.md §5), through `Write.generate` until the
// verbs land: column generators run first, then each `.generate` block in
// chain order over the draft the earlier ones filled; a value the payload
// supplies always wins; `onUpdate` is opt-in; the timestamp presets read
// the Effect Clock; a query-backed generator runs through the given
// adapter.

let codeCalls = 0;

class Post extends Model.define("Post", "posts", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  title: Column.String,
  code: Column.String.pipe(
    Column.generate(() => {
      codeCalls += 1;
      return "c1";
    }),
  ),
  touched: Column.String.pipe(Column.generate(() => "touched", { onUpdate: true })),
  slug: Column.String,
  path: Column.String,
  a: Column.String,
  b: Column.String,
  position: Column.Int32,
  stamp: Column.String,
})
  .generate({
    slug: (draft) => `${draft.title}:${draft.code}`,
    a: () => "A",
    // a same-block sibling is not visible: the block sees the draft as it
    // was before the block ran
    b: (draft) => String(draft.a),
    position: (_draft, q) => q.count().pipe(Effect.map((n) => n + 1)),
  })
  .generate({
    path: (draft) => `/${draft.slug}`,
    stamp: Model.generate(() => "stamped", { onUpdate: true }),
  })
  .base() {}

class Stamped extends Model.define("Stamped", "stamped", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  title: Column.String,
  createdAt: Column.createdAt,
  updatedAt: Column.updatedAt,
}).base() {}

const posts = () => new FakeAdapter({ posts: [{ id: 1 }, { id: 2 }] });

// `Write.generate` is typed loosely at runtime (the E and R readers live
// at the type level); the fixtures here need no service beyond the clock.
const run = <A, E>(effect: Effect.Effect<A, E, any>) =>
  Effect.runPromise(effect as Effect.Effect<A, E, never>);

describe("Write.generate on create", () => {
  test("column generators first, then blocks in order, each over the draft the earlier ones filled", async () => {
    const adapter = posts();
    const out = await run(Write.generate(Post, { title: "t" }, "create", adapter));
    expect(out).toMatchObject({
      title: "t",
      code: "c1",
      touched: "touched",
      slug: "t:c1",
      path: "/t:c1",
      a: "A",
      b: "undefined",
      position: 3,
      stamp: "stamped",
    });
    // the query-backed generator ran through the adapter it was given
    expect(adapter.calls.map((call) => call.method)).toEqual(["count"]);
  });

  test("an explicit value wins: the generator does not run", async () => {
    codeCalls = 0;
    const out = await run(Write.generate(Post, { title: "t", code: "mine", slug: "given" }, "create", posts()));
    expect(out).toMatchObject({ code: "mine", slug: "given", path: "/given" });
    expect(codeCalls).toBe(0);
  });

  test("the generated draft is a new object; the input is untouched", async () => {
    const input = { title: "t" };
    const out = await run(Write.generate(Post, input, "create", posts()));
    expect(out).not.toBe(input);
    expect(input).toEqual({ title: "t" });
  });
});

describe("Write.generate on update", () => {
  test("only onUpdate generators run, and only for columns the request leaves out", async () => {
    const out = await run(Write.generate(Post, { title: "t2" }, "update", posts()));
    expect(out).toEqual({ title: "t2", touched: "touched", stamp: "stamped" });
    const explicit = await run(Write.generate(Post, { touched: "kept" }, "update", posts()));
    expect(explicit).toEqual({ touched: "kept", stamp: "stamped" });
  });
});

describe("the timestamp presets read the Clock", () => {
  test("TestClock drives createdAt and updatedAt on create; only updatedAt moves on update", async () => {
    const program = Effect.gen(function* () {
      yield* TestClock.setTime(1_700_000_000_000);
      const created = yield* Write.generate(Stamped, { title: "t" }, "create", posts());
      yield* TestClock.setTime(1_700_000_005_000);
      const updated = yield* Write.generate(Stamped, { title: "t2" }, "update", posts());
      return { created, updated };
    });
    const { created, updated } = await run(program.pipe(Effect.provide(TestClock.layer())));
    expect(created["createdAt"]).toEqual(Temporal.Instant.fromEpochMilliseconds(1_700_000_000_000));
    expect(created["updatedAt"]).toEqual(Temporal.Instant.fromEpochMilliseconds(1_700_000_000_000));
    expect(updated).toEqual({
      title: "t2",
      updatedAt: Temporal.Instant.fromEpochMilliseconds(1_700_000_005_000),
    });
  });
});

describe("Model.generate", () => {
  test("tagging never mutates the function: one function may carry different options in different entries", async () => {
    const stamp = () => "s";
    class Twice extends Model.define("Twice", "twice", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      a: Column.String,
      b: Column.String,
    })
      .generate({ a: Model.generate(stamp, { onUpdate: true }), b: Model.generate(stamp) })
      .base() {}
    expect(await run(Write.generate(Twice, {}, "update", posts()))).toEqual({ a: "s" });
    expect(stamp()).toBe("s");
  });
});

describe("the chain step's declaration", () => {
  test("an entry that is not a function is refused at the definition, by name", () => {
    expect(() =>
      Model.define("Bad", "bad", { id: Column.Int32.pipe(Column.generated), slug: Column.String }).generate({
        slug: undefined as never,
      }),
    ).toThrow(/"slug".*not a function/);
  });

  test("a key naming no column is refused at the definition, and the blocks read back in order", () => {
    expect(() =>
      Model.define("Bad", "bad", { id: Column.Int32.pipe(Column.generated) }).generate({
        nope: () => "x",
      } as never),
    ).toThrow(/"nope".*not a declared column of Bad/);
    expect(Model.generators(Post).map((block) => Object.keys(block))).toEqual([
      ["slug", "a", "b", "position"],
      ["path", "stamp"],
    ]);
  });
});

describe("a .generate entry over a column's own generator", () => {
  // A column's generator is declared in one place (writes.md §5): refused by
  // name at the step, override included, rather than accepted and never run.
  const columns = () => ({
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    code: Column.String.pipe(Column.generate(() => "column")),
  });
  const refusal = (step: string) =>
    `${step}: "code" has a generator piped on its column (Column.generate); a column's generator is declared in one place`;

  test("is refused on a model, with and without { override: true }", () => {
    expect(() =>
      Model.define("Piped", "pipeds", columns())
        // @ts-expect-error `code` pipes its own generator
        .generate({ code: () => "block" }),
    ).toThrow(refusal(".generate on model Piped"));
    expect(() =>
      Model.define("Piped", "pipeds", columns())
        // @ts-expect-error `code` pipes its own generator, and an override cannot replace it
        .generate({ code: Model.generate(() => "block", { override: true }) }),
    ).toThrow(refusal(".generate on model Piped"));
  });

  test("is refused on a trait", () => {
    expect(() =>
      Model.trait({ code: columns().code })
        // @ts-expect-error `code` pipes its own generator
        .generate({ code: () => "block" }),
    ).toThrow(refusal(".generate on a trait"));
  });

  test("is refused at .with when the trait generates a column the host pipes a generator on", () => {
    class Coded extends Model.trait({ code: Column.String }).generate({ code: () => "trait" }).base() {}
    expect(() =>
      Model.define("Piped", "pipeds", columns())
        .with(Coded)
        // @ts-expect-error `.with` returned the refusal, not the chain
        .base(),
    ).toThrow(refusal(".with(Coded) on model Piped"));
  });
});
