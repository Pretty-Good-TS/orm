import { describe, expectTypeOf, test } from "vitest";
import { Effect, Schema } from "effect";
import type * as Brand from "effect/Brand";
import * as Issue from "effect/SchemaIssue";
import type { Kysely } from "kysely";
import type { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";

class RRule {
  constructor(readonly text: string) {}
}
class Money {
  constructor(readonly cents: number) {}
}

const Rule = Column.String.pipe(
  Column.decodeTo(Schema.instanceOf(RRule), {
    decode: (text) => {
      // the base's untagged decoded type, inferred through the pipe
      expectTypeOf(text).toEqualTypeOf<string>();
      return new RRule(text);
    },
    encode: (rule) => {
      expectTypeOf(rule).toEqualTypeOf<RRule>();
      return rule.text;
    },
  }),
);
const Cents = Column.Int32.pipe(
  Column.decodeTo(Schema.instanceOf(Money), {
    decode: (cents) => {
      expectTypeOf(cents).toEqualTypeOf<number>();
      return new Money(cents);
    },
    encode: (money) => money.cents,
  }),
);
const Status = Schema.Literals(["draft", "published", "archived"]);
const codes = ["draft", "published", "archived"] as const;
const StatusColumn = Column.Int16.pipe(
  Column.decodeTo(Status, {
    decode: (code) => codes[code]!,
    encode: (name) => codes.indexOf(name),
  }),
);
const Tags = Column.String.pipe(
  Column.decodeTo(Schema.Array(Schema.String), {
    decode: (text) => text.split(","),
    encode: (tags) => tags.join(","),
  }),
);

class Event extends Model.define("Event", "events", {
  id: Column.Int32,
  rule: Rule,
  expires: Column.Nullable(Rule),
  cents: Cents,
  status: StatusColumn,
  tags: Tags,
}).base() {}

describe("Column.decodeTo types", () => {
  test("the value type is the target's, branded with the base's kind; Untagged strips it", async () => {
    const event = (await Event.first())!;
    expectTypeOf(event.rule).toEqualTypeOf<RRule & Brand.Brand<"orm/text">>();
    expectTypeOf(event.expires).toEqualTypeOf<(RRule & Brand.Brand<"orm/text">) | null>();
    expectTypeOf(event.cents).toEqualTypeOf<Money & Brand.Brand<"orm/int32">>();
    expectTypeOf(event.status).toEqualTypeOf<("draft" | "published" | "archived") & Brand.Brand<"orm/int16">>();
    expectTypeOf<Column.KindOf<Event["cents"]>>().toEqualTypeOf<"int32">();
    expectTypeOf<Column.KindOf<Event["tags"]>>().toEqualTypeOf<"text">();
    expectTypeOf<Column.Untagged<Event["cents"]>>().toEqualTypeOf<Money>();
    expectTypeOf<Column.TagOf<Event["cents"]>>().toEqualTypeOf<never>();
  });

  test("values at every door are decoded values", () => {
    void Event.where((e) => e.rule.eq(new RRule("FREQ=DAILY")));
    void Event.where((e) => e.cents.in([new Money(1)]));
    void Event.where((e) => e.status.eq("published"));
    void Event.where({ cents: new Money(1), status: "draft" });
    void Event.where((e) => e.expires.isNull());
    // @ts-expect-error the wire form is not a value: text is refused where an RRule is expected
    void Event.where((e) => e.rule.eq("FREQ=DAILY"));
    // @ts-expect-error cents are a Money, not a number
    void Event.where({ cents: 500 });
    // @ts-expect-error a code is not a status name
    void Event.where((e) => e.status.eq(1));
  });

  test("sum and avg follow the numeric base kind; min and max return the decoded domain", () => {
    expectTypeOf(Event.sum((e) => e.cents)).toEqualTypeOf<Orm.EffectPromise<number | null, Orm.ReadError>>();
    expectTypeOf(Event.max((e) => e.cents)).toEqualTypeOf<Orm.EffectPromise<Money | null, Orm.ReadError>>();
    expectTypeOf(Event.min((e) => e.rule)).toEqualTypeOf<Orm.EffectPromise<RRule | null, Orm.ReadError>>();
    // @ts-expect-error a text base does not sum
    void Event.sum((e) => e.rule);
  });
});

describe("ordering and comparison follow the base kind", () => {
  test("text and numeric bases order and compare by default; values are decoded values", () => {
    void Event.order((e) => e.cents);
    void Event.order((e) => e.rule, "desc");
    void Event.order((e) => e.status);
    void Event.where((e) => e.cents.gt(new Money(1)));
    void Event.where((e) => e.rule.lt(new RRule("FREQ=")));
    void Event.where((e) => e.status.gte("published"));
    // @ts-expect-error the comparison value is a Money, not the wire number
    void Event.where((e) => e.cents.gt(5));
  });

  test("a hand-rolled unkinded opaque column has equality but no order and no comparison", () => {
    const Opaque = Schema.declareConstructor<RRule>()([], () => (input, ast) =>
      typeof input === "string"
        ? Effect.succeed(new RRule(input))
        : Effect.fail(new Issue.InvalidType(ast, input)),
    );
    class Legacy extends Model.define("Legacy", "legacies", { id: Column.Int32, rule: Opaque }).base() {}
    void Legacy.where((l) => l.rule.eq(new RRule("x")));
    void Legacy.where((l) => l.rule.in([new RRule("x")]));
    // @ts-expect-error an unkinded opaque value has no order the matcher could apply
    void Legacy.order((l) => l.rule);
    // @ts-expect-error nor a comparison
    void Legacy.where((l) => l.rule.gt(new RRule("x")));
    // @ts-expect-error nor min
    void Legacy.min((l) => l.rule);
    // a plain unkinded primitive column keeps the primitive's order
    class Plain extends Model.define("Plain", "plains", { id: Column.Int32, n: Schema.Number }).base() {}
    void Plain.order((p) => p.n);
    void Plain.where((p) => p.n.gt(1));
  });

  test("a boolean column orders but does not compare, as before", () => {
    class Flag extends Model.define("Flag", "flags", { id: Column.Int32, on: Column.Boolean }).base() {}
    void Flag.order((f) => f.on);
    // @ts-expect-error no gt on a boolean
    void Flag.where((f) => f.on.gt(true));
    // @ts-expect-error no min on a boolean
    void Flag.min((f) => f.on);
  });
});

describe("serialization follows the base kind", () => {
  test("a scalar-base custom value serializes as its wire type, a literal column keeps its literals", async () => {
    const out = (await Event.first())!.toJSON();
    expectTypeOf(out.rule).toEqualTypeOf<string>();
    expectTypeOf(out.expires).toEqualTypeOf<string | null>();
    expectTypeOf(out.cents).toEqualTypeOf<number>();
    expectTypeOf(out.status).toEqualTypeOf<number>();
    expectTypeOf(out.tags).toEqualTypeOf<string>();
    class Tagged extends Model.define("Tagged", "tagged", {
      id: Column.Int32,
      kind: Column.Literal("a", "b"),
      cents: Cents.pipe(Schema.brand("Tagged.cents")),
    }).base() {}
    const tagged = (await Tagged.first())!.toJSON();
    expectTypeOf(tagged.kind).toEqualTypeOf<"a" | "b">();
    expectTypeOf(tagged.cents).toEqualTypeOf<number & Brand.Brand<"Tagged.cents">>();
  });
});

interface EventsDatabase {
  events: { id: number; rule: string; expires: string | null; cents: number; status: number; tags: string };
}
interface DriftedDatabase {
  events: { id: number; rule: string; expires: string | null; cents: string; status: number; tags: string };
}
declare const db: Kysely<EventsDatabase>;
declare const adapter: KyselyAdapter<EventsDatabase, "postgres">;
declare const drifted: Kysely<DriftedDatabase>;
declare const driftedAdapter: KyselyAdapter<DriftedDatabase, "postgres">;

describe("the kysely schema seam reads the kind's wire type", () => {
  test("a custom column composes against a DB column of its base kind's wire type and refuses another", () => {
    void db.selectFrom("events").where(adapter.filter(Event.where({ id: 1 })));
    // @ts-expect-error cents is an int32 base, so the DB column must read as a number, not text
    void drifted.selectFrom("events").where(driftedAdapter.filter(Event.where({ id: 1 })));
  });
});

class Version {
  constructor(readonly major: number, readonly minor: number, readonly patch: number) {}
}
const VersionShape = Schema.Struct({ major: Schema.Number, minor: Schema.Number, patch: Schema.Number });
const Release = Column.Json(VersionShape).pipe(
  Column.decodeTo(Schema.instanceOf(Version), {
    decode: (stored) => {
      expectTypeOf(stored).toEqualTypeOf<{ readonly major: number; readonly minor: number; readonly patch: number }>();
      return new Version(stored.major, stored.minor, stored.patch);
    },
    encode: (v) => ({ major: v.major, minor: v.minor, patch: v.patch }),
  }),
);
class Package extends Model.define("Package", "packages", {
  id: Column.Int32,
  version: Release,
  previous: Column.Nullable(Release),
}).base() {}

describe("Column.decodeTo over a json base", () => {
  test("the value is the target under the json kind; the phantom keeps the base schema; Untagged is the decoded type", async () => {
    const pkg = (await Package.first())!;
    expectTypeOf<Column.KindOf<Package["version"]>>().toEqualTypeOf<"json">();
    expectTypeOf<Column.Untagged<Package["version"]>>().toEqualTypeOf<Version>();
    expectTypeOf<Column.Untagged<Package["previous"]>>().toEqualTypeOf<Version | null>();
    expectTypeOf<Column.JsonSchemaOf<Package["version"]>>().toEqualTypeOf<typeof VersionShape>();
    expectTypeOf(pkg.version.major).toEqualTypeOf<number>();
  });

  test("at, contains, and has are typed from the base schema; eq takes the decoded value", () => {
    void Package.where((p) => p.version.at((f) => f.major).gt(1));
    void Package.where((p) => p.version.contains({ minor: 9 }));
    void Package.where((p) => p.version.has("major"));
    void Package.where((p) => p.version.eq(new Version(1, 2, 3)));
    void Package.where({ previous: new Version(1, 2, 3) });
    // @ts-expect-error not a key of the stored shape
    void Package.where((p) => p.version.at((f) => f.tag).gt(1));
    // @ts-expect-error a needle key outside the shape
    void Package.where((p) => p.version.contains({ tag: "x" }));
    // @ts-expect-error text is not a Version
    void Package.where((p) => p.version.eq("1.2.3"));
    // @ts-expect-error a json base has no order without a sort key
    void Package.order((p) => p.version);
    // @ts-expect-error nor a comparison
    void Package.where((p) => p.version.gt(new Version(1, 0, 0)));
  });

  test("serialization is the base schema's encoded side", async () => {
    const out = (await Package.first())!.toJSON();
    expectTypeOf(out.version).toEqualTypeOf<{ readonly major: number; readonly minor: number; readonly patch: number }>();
    expectTypeOf(out.previous).toEqualTypeOf<{ readonly major: number; readonly minor: number; readonly patch: number } | null>();
  });
});
