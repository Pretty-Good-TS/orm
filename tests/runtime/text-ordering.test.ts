import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Reflect_ from "../../src/model/Reflect.js";
import Collation from "../../src/query/Collation.js";
import Matcher from "../../src/query/Matcher.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

// Text ordering in memory (docs/implemented/text-ordering.md): the adapter
// supplies its database's comparison through `matcher.text`, a column can
// state its own (`Column.collation`), and nothing declines over a text
// order. tests/integration/text-ordering.test.ts compares with Postgres.

const sorted = (collation: Collation, words: readonly string[]) => [...words].sort(collation.compare);
const WORDS = ["banana", "Apple", "apple", "Zebra", "éclair", "eclair", "zebra", "Österreich", "ost"];

describe("Collation", () => {
  test("code point is code-point order, not UTF-16 code-unit order", () => {
    expect(sorted(Collation.codePoint, WORDS)).toEqual([
      "Apple", "Zebra", "apple", "banana", "eclair", "ost", "zebra", "Österreich", "éclair",
    ]);
    // U+FF5E (a BMP character) sorts before U+1F600 (an astral one) by code
    // point; JavaScript's `<` has them the other way round
    expect(sorted(Collation.codePoint, ["\u{1F600}", "\uFF5E", "a"])).toEqual(["a", "\uFF5E", "\u{1F600}"]);
    expect(["\u{1F600}", "\uFF5E"].sort()).toEqual(["\u{1F600}", "\uFF5E"]);
    expect(Collation.codePoint.compare("ab", "abc")).toBeLessThan(0);
    expect(Collation.codePoint.compare("x", "x")).toBe(0);
  });

  test("the names that mean code point", () => {
    for (const name of ["C", "POSIX", "C.UTF-8", "C.utf8", "ucs_basic", "pg_c_utf8", "BINARY", "utf8mb4_0900_bin"])
      expect(Collation.named(name), name).toBe(Collation.codePoint);
  });

  test("language collations: ICU names, C library names, bare tags", () => {
    const root = ["apple", "Apple", "banana", "eclair", "éclair", "ost", "Österreich", "zebra", "Zebra"];
    for (const name of ["und-x-icu", "unicode", "en-x-icu", "en_US.UTF-8", "en_US", "en-US", "de_DE.utf8@euro"])
      expect(sorted(Collation.named(name), WORDS), name).toEqual(root);
    // Swedish puts Ö after z
    expect(sorted(Collation.named("sv-x-icu"), WORDS).at(-1)).toBe("Österreich");
    expect(sorted(Collation.named("sv_SE.UTF-8"), WORDS).at(-1)).toBe("Österreich");
    // a deterministic language collation: equality stays "the same text"
    expect(Collation.named("en-x-icu").equal).toBeUndefined();
    // so only equal texts tie: a composed and a decomposed accent do not
    expect(Collation.named("en-x-icu").compare("\u00e9", "e\u0301")).not.toBe(0);
    // an unknown name is the root locale, never an error
    expect(sorted(Collation.named("English_United States.1252"), WORDS)).toEqual(root);
  });

  test("ICU strength and alternate handling in the tag", () => {
    const base = Collation.named("und-u-ks-level1-x-icu");
    expect(base.compare("a", "Á")).toBe(0);
    expect(base.equal!("resume", "Résumé")).toBe(true);
    const accent = Collation.named("und-u-ks-level2");
    expect(accent.equal!("a", "A")).toBe(true);
    expect(accent.equal!("a", "á")).toBe(false);
  });

  test("MySQL: the default is accent- and case-insensitive, in order, equality and LIKE", () => {
    const ai = Collation.named("utf8mb4_0900_ai_ci");
    expect(ai.equal!("a@x.com", "A@X.COM")).toBe(true);
    expect(ai.equal!("resume", "Résumé")).toBe(true);
    expect(ai.equal!("a", "b")).toBe(false);
    expect(ai.fold!("Résumé")).toBe("resume");
    // NO PAD from 0900: a trailing space counts
    expect(ai.equal!("a", "a ")).toBe(false);
    const asCi = Collation.named("utf8mb4_0900_as_ci");
    expect([asCi.equal!("a", "A"), asCi.equal!("a", "á")]).toEqual([true, false]);
    const asCs = Collation.named("utf8mb4_0900_as_cs");
    expect([asCs.equal!("a", "A"), asCs.equal!("é", "e\u0301")]).toEqual([false, true]);
    // older collations pad: trailing spaces do not count
    const general = Collation.named("utf8mb4_general_ci");
    expect([general.equal!("a", "A  "), general.equal!("a", " a")]).toEqual([true, false]);
    expect(Collation.named("utf8mb4_bin").equal!("a", "a  ")).toBe(true);
    // a language in the name
    expect(sorted(Collation.named("utf8mb4_sv_0900_ai_ci"), ["z", "ö", "o"])).toEqual(["o", "z", "ö"]);
    expect(sorted(Collation.named("utf8mb4_0900_ai_ci"), ["z", "ö", "o"])[2]).toBe("z");
  });

  test("SQLite: NOCASE folds ASCII letters only; RTRIM ignores trailing spaces", () => {
    const nocase = Collation.named("NOCASE");
    expect([nocase.equal!("abc", "ABC"), nocase.equal!("é", "É")]).toEqual([true, false]);
    expect(sorted(nocase, ["b", "A", "a", "B"])).toEqual(["A", "a", "b", "B"].sort(nocase.compare));
    expect(nocase.compare("a", "B")).toBeLessThan(0);
    expect(Collation.named("RTRIM").equal!("a", "a   ")).toBe(true);
  });

  test("what pg_database says", () => {
    const root = Collation.locale("und");
    const same = (collation: Collation, like: Collation) =>
      expect(sorted(collation, WORDS)).toEqual(sorted(like, WORDS));
    expect(Collation.postgresDatabase({ datlocprovider: "b", datlocale: "C.UTF-8" })).toBe(Collation.codePoint);
    expect(Collation.postgresDatabase({ datlocprovider: "c", datcollate: "C" })).toBe(Collation.codePoint);
    expect(Collation.postgresDatabase({ datlocprovider: "c", datcollate: "C.UTF-8" })).toBe(Collation.codePoint);
    same(Collation.postgresDatabase({ datlocprovider: "c", datcollate: "en_US.UTF-8" }), root);
    same(Collation.postgresDatabase({ datlocprovider: "i", datcollate: "en_US.UTF-8", datlocale: "sv" }), Collation.locale("sv"));
    same(Collation.postgresDatabase({ datlocprovider: "i", daticulocale: "sv" }), Collation.locale("sv"));
    same(Collation.postgresDatabase({}), root);
  });

  test("each dialect's usual setup", () => {
    expect(Collation.usual("sqlite")).toBe(Collation.codePoint);
    expect(Collation.usual("mysql").equal!("a", "Á")).toBe(true);
    expect(Collation.usual("postgres").equal).toBeUndefined();
    expect(Collation.usual("postgres").compare("a", "B")).toBeLessThan(0);
  });
});

class Word extends Model.define("TextWord", "text_words", {
  id: Column.Int32,
  listId: Column.Int32,
  // the adapter's collation
  word: Column.String,
  // a column with a collation of its own
  code: Column.String.pipe(Column.collation("C")),
  tag: Column.Nullable(Column.String).pipe(Column.collation({ compare: (a, b) => a.length - b.length })),
})
  .associations(
    (Base) =>
      class extends Base {
        list = Association.belongsTo(List);
      },
  )
  .scope({ afterM: (q) => q.where((w) => w.word.gt("m")), isApple: (q) => q.where({ word: "apple" }) })
  .base() {}
class List extends Model.define("TextList", "text_lists", { id: Column.Int32 })
  .associations(
    (Base) =>
      class extends Base {
        words = Association.hasMany(Word, { inverse: (w) => w.list });
        firstWord = Association.hasOne(Word.order((w) => w.word), { inverse: (w) => w.list });
        firstCode = Association.hasOne(Word.order((w) => w.code), { inverse: (w) => w.list });
      },
  )
  .base() {}

const rows = () => ({
  text_lists: [{ id: 1 }],
  text_words: ["banana", "Apple", "apple", "Zebra", "éclair", "zebra"].map((word, index) => ({
    id: index + 1,
    list_id: 1,
    word,
    code: word,
    tag: index === 0 ? null : word.slice(0, index),
  })),
});

describe("Column.collation", () => {
  test("is column metadata: a name or a comparison, reported by Model.columns", () => {
    const columns = Object.fromEntries(Model.columns(Word).map((column) => [column.name, column]));
    expect(columns["code"]!.collation).toBe("C");
    expect(typeof (columns["tag"]!.collation as Collation).compare).toBe("function");
    expect(columns["word"]!.collation).toBeUndefined();
    expect(columns["tag"]!.nullable).toBe(true);
    expect(() => Column.String.pipe(Column.collation("" as never))).toThrow(/Column.collation/);
  });
});

describe("the matcher compares text as the adapter and the column say", () => {
  const matcher = (text?: Collation) =>
    Matcher.create({
      ...(text === undefined ? {} : { text }),
      tables: (table) => (rows() as { [table: string]: { [column: string]: unknown }[] })[table] ?? [],
      columns: (table) => (table === "text_words" ? Reflect_.of(Word).columnsByName : undefined),
    });
  const order = (m: Matcher.Instance, column: string, direction: "asc" | "desc" = "asc") =>
    m.sorted(rows().text_words, [{ operand: { column }, direction }], "text_words").map((row) => row.word);

  test("sorted: the adapter's collation, the column's own, code point with neither", () => {
    expect(order(matcher(), "word")).toEqual(["Apple", "Zebra", "apple", "banana", "zebra", "éclair"]);
    expect(order(matcher(Collation.locale("und")), "word")).toEqual(["apple", "Apple", "banana", "éclair", "zebra", "Zebra"]);
    // `code` states C whatever the adapter has
    expect(order(matcher(Collation.locale("und")), "code")).toEqual(["Apple", "Zebra", "apple", "banana", "zebra", "éclair"]);
    // `tag` states a comparison (by length); the NULL is placed, not compared
    expect(order(matcher(Collation.locale("und")), "tag").slice(0, 2)).toEqual(["Apple", "apple"]);
    expect(order(matcher(Collation.locale("und")), "word", "desc")[0]).toBe("Zebra");
  });

  test("gt, lt, min, max and a first row follow it; nothing declines", () => {
    const icu = matcher(Collation.locale("und"));
    const c = matcher();
    const gtM: Query.Condition = { operand: { column: "word" }, op: "gt", value: "m" };
    const passing = (m: Matcher.Instance, condition: Query.Condition) =>
      rows().text_words.filter((row) => m.evaluate(condition, row, "text_words")).map((row) => row.word);
    expect(passing(icu, gtM)).toEqual(["Zebra", "zebra"]);
    // by code point every capital sorts before "m" and é after
    expect(passing(c, gtM)).toEqual(["éclair", "zebra"]);
    // the column's own collation wins over the adapter's
    expect(passing(icu, { operand: { column: "code" }, op: "lte", value: "a" })).toEqual(["Apple", "Zebra"]);
    const agg = (m: Matcher.Instance, verb: "min" | "max", column: string) =>
      m.aggregate({ agg: verb, operand: { column } }, rows().text_words, "text_words");
    expect([agg(icu, "min", "word"), agg(icu, "max", "word")]).toEqual(["apple", "Zebra"]);
    expect([agg(c, "min", "word"), agg(c, "max", "word")]).toEqual(["Apple", "éclair"]);
    expect(agg(icu, "min", "code")).toBe("Apple");
    const first = (column: string): Query.Scalar => ({
      model: "TextWord",
      table: "text_words",
      select: { operand: { column: "word" } },
      first: { order: [{ operand: { column }, direction: "asc" }, { operand: { column: "id" }, direction: "asc" }] },
      conditions: [{ operand: { column: "list_id" }, op: "eq", outerColumn: "id", outerTable: "text_lists" }],
    });
    expect(icu.scalar(first("word"), { id: 1 }, "text_lists")).toBe("apple");
    expect(c.scalar(first("word"), { id: 1 }, "text_lists")).toBe("Apple");
    // a first row by text, and by a column of unknown kind, is supported
    for (const m of [icu, c, Matcher.create({ tables: () => [] })])
      expect(m.supports([{ operand: { scalar: first("word") }, op: "eq", value: "x" }])).toBe(true);
  });

  test("a collation with its own equality: eq, neq, in and like follow it", () => {
    const mysql = matcher(Collation.named("utf8mb4_0900_ai_ci"));
    const passing = (m: Matcher.Instance, condition: Query.Condition) =>
      rows().text_words.filter((row) => m.evaluate(condition, row, "text_words")).map((row) => row.word);
    expect(passing(mysql, { operand: { column: "word" }, op: "eq", value: "APPLE" })).toEqual(["Apple", "apple"]);
    expect(passing(mysql, { operand: { column: "word" }, op: "in", value: ["ZEBRA", "eclair"] })).toEqual(["Zebra", "éclair", "zebra"]);
    expect(passing(mysql, { operand: { column: "word" }, op: "neq", value: "apple" })).toEqual(["banana", "Zebra", "éclair", "zebra"]);
    expect(passing(mysql, { operand: { column: "word" }, op: "like", value: "E%" })).toEqual(["éclair"]);
    // the column that states C keeps exact equality on the same adapter
    expect(passing(mysql, { operand: { column: "code" }, op: "eq", value: "APPLE" })).toEqual([]);
    expect(passing(mysql, { operand: { column: "code" }, op: "like", value: "E%" })).toEqual([]);
    // Postgres' usual setup: order by language, equality exact
    const postgres = matcher(Collation.usual("postgres"));
    expect(passing(postgres, { operand: { column: "word" }, op: "eq", value: "APPLE" })).toEqual([]);
  });

  test("an operator the developer overrides stays theirs", () => {
    const custom = Matcher.create({ text: Collation.locale("und"), ops: { gt: () => true } });
    expect(custom.evaluate({ operand: { column: "word" }, op: "gt", value: "zzz" }, { word: "a" })).toBe(true);
  });
});

describe("the in-memory adapter is a database with a collation", () => {
  test("code point by default; a stated collation orders, takes first rows and serves scopes", async () => {
    const c = new FakeAdapter(rows(), { models: [Word, List] });
    const icu = new FakeAdapter(rows(), { models: [Word, List], collation: "und-x-icu" });
    const words = async (adapter: FakeAdapter) =>
      (await Word.on(adapter).order((w) => w.word).all()).map((w) => w.word);
    expect(await words(c)).toEqual(["Apple", "Zebra", "apple", "banana", "zebra", "éclair"]);
    expect(await words(icu)).toEqual(["apple", "Apple", "banana", "éclair", "zebra", "Zebra"]);
    const firsts = async (adapter: FakeAdapter) => {
      const list = (await List.on(adapter).includes({ firstWord: {}, firstCode: {} }).first())!;
      return [list.firstWord?.word, list.firstCode?.word];
    };
    expect(await firsts(c)).toEqual(["Apple", "Apple"]);
    expect(await firsts(icu)).toEqual(["apple", "Apple"]);
    // a scope over loaded rows is served in memory by the adapter's comparison
    const list = (await List.on(icu).includes({ words: {} }).first())!;
    const before = icu.calls.length;
    expect(list.words.afterM().map((w) => w.word)).toEqual(["Zebra", "zebra"]);
    expect(icu.calls.length).toBe(before);
    // and where/order through a first row by text run in memory, not declined
    expect((await List.on(icu).where((l) => l.firstWord.word.eq("apple")).all()).length).toBe(1);
    const mysql = new FakeAdapter(rows(), { models: [Word, List], dialect: "mysql", collation: "utf8mb4_0900_ai_ci" });
    expect((await Word.on(mysql).where({ word: "APPLE" }).all()).map((w) => w.word)).toEqual(["Apple", "apple"]);
    const loaded = (await List.on(mysql).includes({ words: {} }).first())!;
    expect(loaded.words.isApple().map((w) => w.word)).toEqual(["Apple", "apple"]);
  });
});
