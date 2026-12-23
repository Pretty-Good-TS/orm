import Preload from "../../src/model/Preload.js";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { beforeAll, describe, expect, test } from "vitest";

// The guardrail for the rename invariants (homomorphic mapped types,
// contextual intersections, no string keys): drives the real language
// service's findRenameLocations over fixture files and asserts that renaming
// a declaration reaches every site kind that must co-rename. tsc alone cannot
// catch rename breakage.

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => join(here, "fixtures", name);
const FILES = [
  "Author.ts",
  "Book.ts",
  "Tag.ts",
  "Tagging.ts",
  "SoftDelete.ts",
  "Taggable.ts",
  "usage.ts",
  "columns.ts",
  "arrays.ts",
  "queries.ts",
  "writes.ts",
].map(fixture);

let service: ts.LanguageService;

beforeAll(() => {
  const configPath = join(here, "../../tsconfig.json");
  const config = ts.parseJsonConfigFileContent(
    ts.readConfigFile(configPath, ts.sys.readFile).config,
    ts.sys,
    join(here, "../..")
  );
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => config.options,
    getScriptFileNames: () => FILES,
    getScriptVersion: () => "1",
    getScriptSnapshot: (fileName) =>
      existsSync(fileName)
        ? ts.ScriptSnapshot.fromString(readFileSync(fileName, "utf8"))
        : undefined,
    getCurrentDirectory: () => join(here, "../.."),
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  };
  service = ts.createLanguageService(host, ts.createDocumentRegistry());
});

/** Position of `needle`'s first character within `search` in a fixture. */
const positionOf = (file: string, search: string, needle: string) => {
  const text = readFileSync(file, "utf8");
  const at = text.indexOf(search);
  if (at === -1) throw new Error(`"${search}" not found in ${file}`);
  const inner = search.indexOf(needle);
  if (inner === -1) throw new Error(`"${needle}" not inside "${search}"`);
  return at + inner;
};

const renameTargets = (file: string, position: number) => {
  const locations = service.findRenameLocations(file, position, false, false, {
    providePrefixAndSuffixTextForRename: false,
  });
  expect(locations, "findRenameLocations returned nothing").toBeDefined();
  return locations!.map((location) => ({
    file: location.fileName,
    start: location.textSpan.start,
    text: readFileSync(location.fileName, "utf8").slice(
      location.textSpan.start,
      location.textSpan.start + location.textSpan.length
    ),
  }));
};

const expectSite = (
  targets: ReturnType<typeof renameTargets>,
  file: string,
  search: string,
  needle: string
) => {
  const start = positionOf(file, search, needle);
  const hit = targets.find(
    (target) => target.file === file && target.start === start
  );
  expect(
    hit,
    `rename did not reach ${file} @ "${search}" (offset ${start})`
  ).toBeDefined();
  expect(hit!.text).toBe(needle);
};

const expectNoSite = (targets: ReturnType<typeof renameTargets>, file: string, search: string, needle: string) => {
  const start = positionOf(file, search, needle);
  expect(
    targets.find((target) => target.file === file && target.start === start),
    `rename reached ${file} @ "${search}" (offset ${start}), which is not linked`,
  ).toBeUndefined();
};

describe("rename propagation through one target of a polymorphic member", () => {
  // polymorphic-narrowing.md
  const at = (file: string, search: string, needle: string) =>
    renameTargets(fixture(file), positionOf(fixture(file), search, needle));

  test("the member ↔ filters, orders, include entries and the record", () => {
    const member = at("Book.ts", "holder = Association.belongsTo", "holder");
    expectSite(member, fixture("usage.ts"), "b.holder.is(Author).some(", "holder");
    expectSite(member, fixture("usage.ts"), "b.holder.is(Author).slug", "holder");
    expectSite(member, fixture("usage.ts"), "{ holder: Preload.is(Author", "holder");
    expectSite(member, fixture("usage.ts"), "{ holder: [Preload.is(Author", "holder");
    expectSite(member, fixture("usage.ts"), "[0]!.holder?.is(Author)", "holder");
    const back = at("usage.ts", "{ holder: Preload.is(Author", "holder");
    expectSite(back, fixture("Book.ts"), "holder = Association.belongsTo", "holder");
  });

  test("the target's columns ↔ picks through is", () => {
    const fullName = at("Author.ts", "fullName: Column.String", "fullName");
    expectSite(fullName, fixture("usage.ts"), '.is(Author).some((a) => a.fullName.eq("x"))', "fullName");
    const slug = at("Author.ts", "slug: Column.String", "slug");
    expectSite(slug, fixture("usage.ts"), "b.holder.is(Author).slug", "slug");
    // the member of a chain whose type column is pinned
    expectSite(slug, fixture("usage.ts"), "    .slug;", "slug");
    const owner = at("Book.ts", "owner = Association.belongsTo", "owner");
    expectSite(owner, fixture("usage.ts"), ".first())!.owner", "owner");
    // a reference stored in one column
    expectSite(slug, fixture("usage.ts"), "b.cover.is(Author).slug", "slug");
    const cover = at("Book.ts", "cover = Association.belongsTo", "cover");
    expectSite(cover, fixture("usage.ts"), "b.cover.is(Author).some(", "cover");
    expectSite(cover, fixture("usage.ts"), "b.cover.is(Author).slug", "cover");
  });

  test("the target's members ↔ the children of its entry, alone and in a list", () => {
    const latest = at("Author.ts", "latestBook = Association.hasOne", "latestBook");
    expectSite(latest, fixture("usage.ts"), "Preload.is(Author, { latestBook: {} })", "latestBook");
    const top = at("Author.ts", "topBook = Association.hasOne", "topBook");
    expectSite(top, fixture("usage.ts"), "Preload.is(Author, { topBook: {} })", "topBook");
    const back = at("usage.ts", "Preload.is(Author, { topBook: {} })", "topBook");
    expectSite(back, fixture("Author.ts"), "topBook = Association.hasOne", "topBook");
  });

  test("the target class ↔ the argument of is and of Preload.is", () => {
    const author = at("Author.ts", "class Author ", "Author");
    expectSite(author, fixture("usage.ts"), "b.holder.is(Author).slug", "Author");
    expectSite(author, fixture("usage.ts"), "b.cover.is(Author).slug", "Author");
    expectSite(author, fixture("usage.ts"), "Preload.is(Author, { latestBook", "Author");
    expectSite(author, fixture("usage.ts"), "holder?.is(Author)", "Author");
  });
});

describe("rename propagation through a hasOne whose target is a relation", () => {
  // has-one-relation-target.md: the target is `Book.fiction().order((b) =>
  // b.rating, "desc")`, written inside Author's association step, in a
  // file Book imports back.
  test("target column ↔ the order pick and the criteria key inside the target", () => {
    const rating = renameTargets(fixture("Book.ts"), positionOf(fixture("Book.ts"), "rating: Column.Int32", "rating"));
    expectSite(rating, fixture("Author.ts"), 'order((b) => b.rating, "desc")', "rating");
    expectSite(rating, fixture("usage.ts"), ".order((a) => a.topBook.rating)", "rating");
    expectSite(rating, fixture("usage.ts"), "a.topBook.some((b) => b.rating.gte(4))", "rating");
    const title = renameTargets(fixture("Book.ts"), positionOf(fixture("Book.ts"), "title: Column.String", "title"));
    expectSite(title, fixture("Author.ts"), ".order((b) => b.title)", "title");
    expectSite(title, fixture("usage.ts"), "a.topBook.title.eq", "title");
    expectSite(title, fixture("usage.ts"), ".topBook)?.title", "title");
    const genre = renameTargets(fixture("Book.ts"), positionOf(fixture("Book.ts"), 'genre: Column.Literal("fiction", "nonfiction")', "genre"));
    expectSite(genre, fixture("Author.ts"), 'Book.where({ genre: "nonfiction" })', "genre");
  });

  test("target scope ↔ the scope call inside the target", () => {
    const fiction = renameTargets(fixture("Book.ts"), positionOf(fixture("Book.ts"), "fiction: Model.scope(", "fiction"));
    expectSite(fiction, fixture("Author.ts"), "Book.fiction().order", "fiction");
    const back = renameTargets(fixture("Author.ts"), positionOf(fixture("Author.ts"), "Book.fiction().order", "fiction"));
    expectSite(back, fixture("Book.ts"), "fiction: Model.scope(", "fiction");
  });

  test("the belongsTo on the target ↔ the inverse selector beside a query target", () => {
    const author = renameTargets(fixture("Book.ts"), positionOf(fixture("Book.ts"), "author = Association.belongsTo", "author"));
    expectSite(author, fixture("Author.ts"), "inverse: (pick) => pick.author", "author");
    expectSite(author, fixture("usage.ts"), "Author.includes({ topBook: { author: {} } })", "author");
  });

  test("the member ↔ include literals, specs, where and order paths, the lazy access", () => {
    const member = renameTargets(fixture("Author.ts"), positionOf(fixture("Author.ts"), "topBook = Association.hasOne", "topBook"));
    expectSite(member, fixture("usage.ts"), "Author.includes({ topBook: { author: {} } })", "topBook");
    expectSite(member, fixture("usage.ts"), "Preload.spec(Author, { topBook: {} })", "topBook");
    expectSite(member, fixture("usage.ts"), "a.topBook.title.eq", "topBook");
    expectSite(member, fixture("usage.ts"), ".order((a) => a.topBook.rating)", "topBook");
    expectSite(member, fixture("usage.ts"), "a.topBook.some(", "topBook");
    expectSite(member, fixture("usage.ts"), "(await Author.first())!.topBook)", "topBook");
    const back = renameTargets(fixture("usage.ts"), positionOf(fixture("usage.ts"), "Preload.spec(Author, { topBook: {} })", "topBook"));
    expectSite(back, fixture("Author.ts"), "topBook = Association.hasOne", "topBook");
  });
});

describe("rename propagation through an ordered hasMany", () => {
  // ordered-has-many.md: the target is a relation written inside Author's
  // association step, in a file Book imports back.
  test("target column, scope and belongsTo reach the target and its uses", () => {
    const rating = renameTargets(fixture("Book.ts"), positionOf(fixture("Book.ts"), "rating: Column.Int32", "rating"));
    expectSite(rating, fixture("Author.ts"), 'Book.byGenre("fiction").order((b) => b.rating, "desc")', "rating");
    expectSite(rating, fixture("usage.ts"), "a.rankedBooks.some((b) => b.rating.gte(4))", "rating");
    const genre = renameTargets(fixture("Book.ts"), positionOf(fixture("Book.ts"), 'genre: Column.Literal("fiction", "nonfiction")', "genre"));
    expectSite(genre, fixture("Author.ts"), 'Book.where({ genre: "nonfiction" }).order((b) => b.title)', "genre");
    const scope = renameTargets(fixture("Book.ts"), positionOf(fixture("Book.ts"), "byGenre: (q) =>", "byGenre"));
    expectSite(scope, fixture("Author.ts"), 'Book.byGenre("fiction").order', "byGenre");
    const author = renameTargets(fixture("Book.ts"), positionOf(fixture("Book.ts"), "author = Association.belongsTo", "author"));
    expectSite(author, fixture("Author.ts"), "inverse: (ranked) => ranked.author", "author");
    expectSite(author, fixture("usage.ts"), "Author.includes({ rankedBooks: { author: {} } })", "author");
  });

  test("the member ↔ include literals, specs, filters, the lazy access", () => {
    const member = renameTargets(fixture("Author.ts"), positionOf(fixture("Author.ts"), "rankedBooks = Association.hasMany", "rankedBooks"));
    expectSite(member, fixture("usage.ts"), "Author.includes({ rankedBooks: { author: {} } })", "rankedBooks");
    expectSite(member, fixture("usage.ts"), "Preload.spec(Author, { rankedBooks: {} })", "rankedBooks");
    expectSite(member, fixture("usage.ts"), "a.rankedBooks.some(", "rankedBooks");
    expectSite(member, fixture("usage.ts"), "(await Author.first())!.rankedBooks)", "rankedBooks");
    const back = renameTargets(fixture("usage.ts"), positionOf(fixture("usage.ts"), "Preload.spec(Author, { rankedBooks: {} })", "rankedBooks"));
    expectSite(back, fixture("Author.ts"), "rankedBooks = Association.hasMany", "rankedBooks");
  });
});

describe("rename propagation through traits", () => {
  test("trait scope ↔ host scope calls, Model.scopes refs, scoped preload refs; and back", () => {
    const targets = renameTargets(fixture("SoftDelete.ts"), positionOf(fixture("SoftDelete.ts"), "deleted: (q) =>", "deleted"));
    expectSite(targets, fixture("usage.ts"), "Book.deleted().all()", "deleted");
    expectSite(targets, fixture("usage.ts"), "= Book.scopes.deleted;", "deleted");
    expectSite(targets, fixture("usage.ts"), "Model.scoped(Book.scopes.deleted, {})", "deleted");
    // the trait's own static calls it
    expectSite(targets, fixture("SoftDelete.ts"), "this.deleted().updateAll", "deleted");
    const back = renameTargets(fixture("usage.ts"), positionOf(fixture("usage.ts"), "Book.deleted().all()", "deleted"));
    expectSite(back, fixture("SoftDelete.ts"), "deleted: (q) =>", "deleted");
  });

  test("trait association ↔ host include literal; join member ↔ the trait's inverse selector", () => {
    const targets = renameTargets(fixture("Taggable.ts"), positionOf(fixture("Taggable.ts"), "taggings = Association.hasMany", "taggings"));
    expectSite(targets, fixture("usage.ts"), "Author.includes({ taggings: {} })", "taggings");
    const inverse = renameTargets(fixture("Tagging.ts"), positionOf(fixture("Tagging.ts"), "taggable = Association.belongsTo.polymorphic", "taggable"));
    expectSite(inverse, fixture("Taggable.ts"), "inverse: (t) => t.taggable", "taggable");
  });

  test("parameter slot ↔ the resolver literal at .with", () => {
    const targets = renameTargets(fixture("SoftDelete.ts"), positionOf(fixture("SoftDelete.ts"), "readonly cascade?: boolean", "cascade"));
    expectSite(targets, fixture("Book.ts"), "() => ({ cascade: true })", "cascade");
  });

  test("trait member ↔ the override picker, host record calls; trait static ↔ host static call", () => {
    // the picker's keys are the later trait's members
    const targets = renameTargets(fixture("SoftDelete.ts"), positionOf(fixture("SoftDelete.ts"), "isDeleted() {\n    return this.archivedAt", "isDeleted"));
    expectSite(targets, fixture("Book.ts"), "[a.isDeleted, a.scopes.active]", "isDeleted");
    expectSite(targets, fixture("usage.ts"), "book.isDeleted() ? book.restore()", "isDeleted");
    const scope = renameTargets(fixture("SoftDelete.ts"), positionOf(fixture("SoftDelete.ts"), "active: (q) => q.where({ archivedAt: null })", "active"));
    expectSite(scope, fixture("Book.ts"), "a.scopes.active]", "active");
    const method = renameTargets(fixture("SoftDelete.ts"), positionOf(fixture("SoftDelete.ts"), "restore() {", "restore"));
    expectSite(method, fixture("usage.ts"), "book.restore() : undefined", "restore");
    const stat = renameTargets(fixture("SoftDelete.ts"), positionOf(fixture("SoftDelete.ts"), "static restoreAll() {", "restoreAll"));
    expectSite(stat, fixture("usage.ts"), "Book.restoreAll()", "restoreAll");
  });

  test("a required column key is not linked between the trait and a host declaring it by hand (drift is a .with error)", () => {
    const fromTrait = renameTargets(fixture("SoftDelete.ts"), positionOf(fixture("SoftDelete.ts"), "{ deletedAt: Column.Nullable(Column.Instant) }", "deletedAt"));
    expectNoSite(fromTrait, fixture("Book.ts"), "deletedAt: Column.Nullable(Column.Instant),", "deletedAt");
    const fromHost = renameTargets(fixture("Book.ts"), positionOf(fixture("Book.ts"), "deletedAt: Column.Nullable(Column.Instant),", "deletedAt"));
    expectNoSite(fromHost, fixture("SoftDelete.ts"), "{ deletedAt: Column.Nullable(Column.Instant) }", "deletedAt");
  });

  test("an abstract member is not linked across .extends (drift is TS2654); the trait's own use is", () => {
    const targets = renameTargets(fixture("SoftDelete.ts"), positionOf(fixture("SoftDelete.ts"), "abstract trashName(): string", "trashName"));
    expectSite(targets, fixture("SoftDelete.ts"), "this.trashName()", "trashName");
    expectNoSite(targets, fixture("Author.ts"), "trashName() {", "trashName");
  });
});

describe("rename propagation", () => {
  test("association declaration ↔ include literals ↔ demand literals", () => {
    const targets = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "books = Association.hasMany", "books")
    );
    // include spec literal (scoped)
    expectSite(targets, fixture("usage.ts"), "books: Model.scoped(", "books");
    // include literal (plain, inline)
    expectSite(
      targets,
      fixture("usage.ts"),
      "{ books: { author: {} } }",
      "books"
    );
    // a Preload spec literal (the composable-spec pattern)
    expectSite(
      targets,
      fixture("usage.ts"),
      "Preload.spec(Author, { books: {} }, spec)",
      "books"
    );
    // the second element of the include door's array form
    expectSite(targets, fixture("queries.ts"), "Author.includes([{ latestBook: {} }, { books: {} }])", "books");
    // the list form of record.include: the tree door, and the second
    // element of the array door on the keepColumns surface
    expectSite(targets, fixture("usage.ts"), "Author.include(await Author.all(), { books: { author: {} } })", "books");
    expectSite(
      targets,
      fixture("usage.ts"),
      "Author.include.keepColumns(await Author.all(), [{ latestBook: {} }, { books: {} }])",
      "books",
    );
    // an existence filter in the expression builder (WhereRefs projection)
    expectSite(targets, fixture("usage.ts"), "a.books.some", "books");
    // NOT asserted: the hand-written TYPE-literal demand (`Preloaded<...,
    // { books: {} }>` in serialize). Type-literal keys are not part of the
    // rename group in TS 6 — but a stale demand key violates the Includes
    // constraint, so the miss is a loud compile error, never silent. The
    // rename-safe idiom for demands is the shared spec constant
    // (`satisfies Model.Includes<...>` + `typeof spec`), asserted above.
  });

  test("belongsTo declaration ↔ the has side's inverse selector, both directions", () => {
    // the has side names the belongsTo on the child; renaming the member
    // reaches every selector that names it, on hasMany and hasOne alike
    const targets = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "author = Association.belongsTo", "author")
    );
    expectSite(targets, fixture("Author.ts"), "hasMany(Book, { inverse: (b) => b.author", "author");
    expectSite(targets, fixture("Author.ts"), "hasOne(Book, { inverse: (b) => b.author", "author");
    // and back from the selector to the declaration
    const back = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "(b) => b.author", "author")
    );
    expectSite(back, fixture("Book.ts"), "author = Association.belongsTo", "author");
  });

  test("polymorphic member ↔ the has side's inverse selector ↔ include literals", () => {
    const targets = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "owner = Association.belongsTo", "owner")
    );
    // the has side's selector naming the polymorphic member
    expectSite(targets, fixture("Author.ts"), "(b) => b.owner", "owner");
    // the include spec literal
    expectSite(targets, fixture("usage.ts"), "{ owner: {} }", "owner");
    // and back from the selector
    const back = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "(b) => b.owner", "owner")
    );
    expectSite(back, fixture("Book.ts"), "owner = Association.belongsTo", "owner");
  });

  test("scope definition ↔ scope refs in preload specs ↔ scope calls", () => {
    const targets = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "recent: (q) => q.where", "recent")
    );
    // the ref in the shared spec
    expectSite(targets, fixture("usage.ts"), "Book.scopes.recent", "recent");
    // the chained call
    expectSite(targets, fixture("usage.ts"), ".recent()", "recent");
  });

  test("scope ref renames back to the definition", () => {
    const targets = renameTargets(
      fixture("usage.ts"),
      positionOf(fixture("usage.ts"), "Book.scopes.recent", "recent")
    );
    expectSite(targets, fixture("Book.ts"), "recent: (q) => q.where", "recent");
    expectSite(targets, fixture("usage.ts"), ".recent()", "recent");
  });

  test("column definition ↔ where criteria keys ↔ expression-builder refs", () => {
    const title = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "title: Column.String", "title")
    );
    expectSite(title, fixture("usage.ts"), '{ title: "t", genre:', "title");
    expectSite(title, fixture("Book.ts"), '{ title: "x" }', "title");
    // Model.cols refs co-rename: they are property accesses, not strings
    expectSite(title, fixture("usage.ts"), "Book.cols.title", "title");

    const fullName = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "fullName: Column.String", "fullName")
    );
    expectSite(fullName, fixture("Author.ts"), "a.fullName.like", "fullName");
    // ...including through an aliased occurrence (Model.alias(...).cols)
    expectSite(
      fullName,
      fixture("usage.ts"),
      'alias("a").cols.fullName',
      "fullName"
    );
    // ...and as a correlated outer reference inside a some() builder
    expectSite(fullName, fixture("usage.ts"), "eq(a.fullName)", "fullName");
    // ...and inside an annotation spec's pick (the typed refs)
    expectSite(fullName, fixture("queries.ts"), "({ d: a.fullName, n: a.books.count() })", "fullName");
  });

  test("a column with a stated name (Column.name): the property co-renames, the stored name stays", () => {
    const shelfMark = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "shelfMark: Column.Nullable", "shelfMark"),
    );
    expectSite(shelfMark, fixture("usage.ts"), "Book.cols.shelfMark", "shelfMark");
    expectSite(shelfMark, fixture("usage.ts"), '{ shelfMark: "A1" }', "shelfMark");
    expectSite(shelfMark, fixture("usage.ts"), "b.shelfMark.isNull", "shelfMark");
    expect(shelfMark.some((target) => target.text.includes("shelf_mark_v2"))).toBe(false);
  });

  test("a nested array branch value links every element", () => {
    const targets = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "author = Association.belongsTo", "author")
    );
    expectSite(targets, fixture("queries.ts"), "{ books: [{ tags: {} }, { author: {} }] }", "author");
    expectSite(targets, fixture("queries.ts"), "Preload.spec(Author, { books: [{ tags: {} }, { author: {} }] })", "author");
  });

  test("a nested array inside a scoped value's children links every element", () => {
    const targets = renameTargets(
      fixture("Tagging.ts"),
      positionOf(fixture("Tagging.ts"), "book = Association.belongsTo(Book)", "book")
    );
    expectSite(targets, fixture("queries.ts"), "{ taggings: [{ tag: {} }, { book: {} }] }", "book");
  });

  test("association declaration reaches an annotation pick's aggregate path", () => {
    const books = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "books = Association.hasMany", "books")
    );
    expectSite(books, fixture("queries.ts"), "n: a.books.count()", "books");
  });

  test("json schema field ↔ record reads and toJSON reads (effect 4 stable maps Struct.Type homomorphically)", () => {
    const pages = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "pages: Schema.Number", "pages")
    );
    expectSite(pages, fixture("queries.ts"), "toJSON().stats.pages", "pages");
    expectSite(pages, fixture("queries.ts"), "(await Book.first())!.stats.pages", "pages");
  });

  test("group pick alias ↔ groups.get object key, bucket and aggregate forms (record-tuple 3.1.1)", () => {
    const g = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "({ g: b.genre })).all();", "g")
    );
    const k = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "({ k: b.genre })).aggregate", "k")
    );
    expectSite(k, fixture("queries.ts"), 'rows.get({ k: "fiction" })', "k");
    expectSite(g, fixture("queries.ts"), '{ g: "fiction" }', "g");
  });

  test("json schema field ↔ path pickers in at() and Column.sortKey, nested too", () => {
    const pages = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "pages: Schema.Number", "pages")
    );
    expectSite(pages, fixture("usage.ts"), "f.pages", "pages");
    expectSite(pages, fixture("Book.ts"), "f.pages]", "pages");
    const runs = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "runs: Schema.Number", "runs")
    );
    expectSite(runs, fixture("usage.ts"), "f.press.runs", "runs");
    expectSite(runs, fixture("Book.ts"), "f.press.runs,", "runs");
    const press = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "press: Schema.Struct", "press")
    );
    expectSite(press, fixture("usage.ts"), "f.press.runs", "press");
    expectSite(press, fixture("Book.ts"), "f.press.runs,", "press");
    // ...and through a singular association path, where the json column
    // is a scalar ref: the picker is typed from the same schema
    expectSite(runs, fixture("queries.ts"), "a.latestBook.stats.at((f) => f.press.runs)", "runs");
    expectSite(press, fixture("queries.ts"), "a.latestBook.stats.at((f) => f.press.runs)", "press");
    const latestBook = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "latestBook = Association.hasOne", "latestBook")
    );
    expectSite(latestBook, fixture("queries.ts"), "a.latestBook.stats", "latestBook");
  });

  test("foreign-key column ↔ the belongsTo's foreignKey picker; model class ↔ foreignKey and target thunks", () => {
    const authorId = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "authorId: Column.Int32", "authorId")
    );
    // the belongsTo's `() => this.column` picker (the key's one home)
    expectSite(authorId, fixture("Book.ts"), "this.authorId", "authorId");
    const sequelOfId = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "sequelOfId: Column.Nullable", "sequelOfId")
    );
    expectSite(sequelOfId, fixture("Book.ts"), "this.sequelOfId", "sequelOfId");
    // the keyed spread's property keys reach the polymorphic pickers, the
    // payload keys and the convention-free binding, in both directions
    const ownerType = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), '{ ownerType: "type", ownerId: "id" }', "ownerType")
    );
    expectSite(ownerType, fixture("Book.ts"), "this.ownerType", "ownerType");
    expectSite(ownerType, fixture("writes.ts"), 'authorId: 1, ownerType: "Author"', "ownerType");
    const ownerId = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), '{ ownerType: "type", ownerId: "id" }', "ownerId")
    );
    expectSite(ownerId, fixture("Book.ts"), "this.ownerId", "ownerId");
    expectSite(ownerId, fixture("writes.ts"), 'ownerType: "Author", ownerId: 1 });', "ownerId");
    const fromPicker = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "this.ownerType", "ownerType")
    );
    expectSite(fromPicker, fixture("Book.ts"), '{ ownerType: "type", ownerId: "id" }', "ownerType");
    // the model class reaches its foreignKey thunk and its polymorphic target thunks
    const author = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "class Author extends", "Author")
    );
    expectSite(author, fixture("Book.ts"), "foreignKey(() => Author)", "Author");
    expectSite(author, fixture("Book.ts"), "() => [Author]", "Author");
    expectSite(author, fixture("Book.ts"), "polymorphic([Author]", "Author");
    // a list-form id column's targets and a single-column preset's targets
    // are class thunks like any other: the class reaches each
    expectSite(author, fixture("Book.ts"), "foreignKey(() => [Author, Tag])", "Author");
    expectSite(author, fixture("Book.ts"), "delimited(() => [Author])", "Author");
    const tag = renameTargets(
      fixture("Tag.ts"),
      positionOf(fixture("Tag.ts"), "class Tag extends", "Tag")
    );
    expectSite(tag, fixture("Book.ts"), "foreignKey(() => [Author, Tag])", "Tag");
    expectSite(tag, fixture("Book.ts"), "discriminator(() => [Author, Tag])", "Tag");
    // the picked list-form id column and its discriminator reach their pickers
    const holderId = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "holderId: Column.Nullable", "holderId")
    );
    expectSite(holderId, fixture("Book.ts"), "id: () => this.holderId", "holderId");
    const holderType = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "holderType: Column.Nullable", "holderType")
    );
    expectSite(holderType, fixture("Book.ts"), "type: () => this.holderType", "holderType");
    // NOT asserted: the convention names. The spread's "owner" string and
    // the `<member>Type`/`<member>Id` convention are bound by name, not by
    // reference, so renaming the member does not reach them; a stale
    // binding is refused by name at reflection, and the pickers above are
    // the rename-safe form.
  });

  test("through declaration ↔ include literals; door members ↔ door selectors", () => {
    // the through member's name reaches include-spec literals like any branch
    const tags = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "tags = Association.hasMany", "tags")
    );
    expectSite(tags, fixture("usage.ts"), "{ tags: {} }", "tags");
    // the doors are property accesses on the hop model's members — renaming
    // either belongsTo reaches the Association.via selector (raw column strings
    // never would)
    const tag = renameTargets(
      fixture("Tagging.ts"),
      positionOf(fixture("Tagging.ts"), "tag = Association.belongsTo(Tag)", "tag")
    );
    expectSite(tag, fixture("Book.ts"), "(t) => [t.book, t.tag]", "tag");
    const book = renameTargets(
      fixture("Tagging.ts"),
      positionOf(fixture("Tagging.ts"), "book = Association.belongsTo(Book)", "book")
    );
    expectSite(book, fixture("Book.ts"), "(t) => [t.book, t.tag]", "book");
    // and back from the selector to the declaration
    const back = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "(t) => [t.book, t.tag]", "tag")
    );
    expectSite(
      back,
      fixture("Tagging.ts"),
      "tag = Association.belongsTo(Tag)",
      "tag"
    );
  });

  test("literal-union column renames through criteria in scope bodies and call sites", () => {
    const targets = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "genre: Column.Literal", "genre")
    );
    expectSite(targets, fixture("usage.ts"), 'genre: "fiction" }', "genre");
  });

  // ----------------------------------------------------------------------
  // Query-side surfaces (fixtures/queries.ts, fixtures/columns.ts): every
  // picker, criteria door, alias key, demand, served verb, and loaded read.
  // Each site is pinned from the declaration; each site KIND is also pinned
  // back from one of its references, as the selector tests above do.

  test("column ↔ pickers: order, pluck, min/max/sum/avg, aggregate/having picks, filtered counts, composite, derivations", () => {
    const rating = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "rating: Column.Int32", "rating")
    );
    expectSite(rating, fixture("queries.ts"), "Book.order((b) => b.rating", "rating");
    expectSite(rating, fixture("queries.ts"), "Book.min((b) => b.rating", "rating");
    expectSite(rating, fixture("queries.ts"), "Book.max((b) => b.rating", "rating");
    expectSite(rating, fixture("queries.ts"), "Book.sum((b) => b.rating", "rating");
    expectSite(rating, fixture("queries.ts"), "Book.avg((b) => b.rating", "rating");
    // aggregate entry pick and having pick
    expectSite(rating, fixture("queries.ts"), "top: g.max((b) => b.rating)", "rating");
    expectSite(rating, fixture("queries.ts"), "g.sum((b) => b.rating).gt(0)", "rating");
    // a plural aggregate's filter builder
    expectSite(rating, fixture("queries.ts"), "count((b) => b.rating.gt(3))", "rating");
    // Condition.composite operands and a derivation's input ref
    expectSite(rating, fixture("queries.ts"), "composite(b.rating, b.id)", "rating");
    expectSite(rating, fixture("queries.ts"), "twice(b.rating, { by: 2 })", "rating");
    // a scope body reading its own args
    expectSite(rating, fixture("Book.ts"), "b.rating.gte(args.floor)", "rating");
    const title = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "title: Column.String", "title")
    );
    expectSite(title, fixture("queries.ts"), "Book.pluck((b) => b.title)", "title");
    // and back from an order pick
    const back = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "Book.order((b) => b.rating", "rating")
    );
    expectSite(back, fixture("Book.ts"), "rating: Column.Int32", "rating");
  });

  test("column ↔ criteria doors: findBy, updateAll (static and relation), scope narrows", () => {
    const title = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "title: Column.String", "title")
    );
    expectSite(title, fixture("queries.ts"), 'Book.findBy({ title: "t" })', "title");
    const rating = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "rating: Column.Int32", "rating")
    );
    expectSite(rating, fixture("queries.ts"), "Book.updateAll({ rating: 1 })", "rating");
    expectSite(rating, fixture("queries.ts"), ".updateAll({ rating: 2 })", "rating");
    const genre = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "genre: Column.Literal", "genre")
    );
    // the `narrows` shape of a tagged scope
    expectSite(genre, fixture("Book.ts"), 'narrows: { genre: "fiction" }', "genre");
    // and back from an updateAll key and from a narrows key
    const fromUpdate = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "Book.updateAll({ rating: 1 })", "rating")
    );
    expectSite(fromUpdate, fixture("Book.ts"), "rating: Column.Int32", "rating");
    const fromNarrows = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), 'narrows: { genre: "fiction" }', "genre")
    );
    expectSite(fromNarrows, fixture("Book.ts"), "genre: Column.Literal", "genre");
  });

  test("column ↔ group keys, projection picks, scalar paths, record reads, toJSON keys", () => {
    const genre = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "genre: Column.Literal", "genre")
    );
    expectSite(genre, fixture("queries.ts"), "Book.groupBy((b) => b.genre).all()", "genre");
    expectSite(genre, fixture("queries.ts"), "({ g: b.genre })", "genre");
    // record reads narrowed by a tagged scope and by criteria
    expectSite(genre, fixture("queries.ts"), "Book.fiction().first())!.genre", "genre");
    expectSite(genre, fixture("queries.ts"), '"fiction" }).first())!.genre', "genre");
    const title = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "title: Column.String", "title")
    );
    expectSite(title, fixture("queries.ts"), "({ x: b.title,", "title");
    expectSite(title, fixture("queries.ts"), "toJSON().title", "title");
    // a column reached through a singular association path
    const fullName = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "fullName: Column.String", "fullName")
    );
    expectSite(fullName, fixture("queries.ts"), "b.author.fullName", "fullName");
    // and back from a toJSON key
    const back = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "toJSON().title", "title")
    );
    expectSite(back, fixture("Book.ts"), "title: Column.String", "title");
  });

  test("array column ↔ criteria, operator refs, the function forms, a path, payloads, record reads", () => {
    const file = fixture("arrays.ts");
    const declaration = 'labels: Column.Array(';
    const sites = [
      '{ labels: ["new"] }',
      's.labels.has("new")',
      "s.labels.length()",
      "Column.Array.has(s.labels",
      "s.shelf.labels.at(0)",
      "s.labels.some(",
      's.labels.append("used")',
      "s.labels.max()",
      "{ id: 1, labels: [] }",
      'updateAll({ labels: ["used"] })',
      'Shelf.where({ labels: ["used"] })',
      "shelf.labels[0]",
      "shelf.toJSON().labels",
    ];
    const labels = renameTargets(file, positionOf(file, declaration, "labels"));
    for (const site of sites) expectSite(labels, file, site, "labels");
    // and back, from a site whose key the narrowing also reads
    const back = renameTargets(file, positionOf(file, sites[0]!, "labels"));
    expectSite(back, file, declaration, "labels");
  });

  test("a plucked column ↔ its picks, orders and preload demands", () => {
    const file = fixture("arrays.ts");
    const declaration = "code: Column.String";
    const sites = [
      "slot.code",
      "k.code",
      "f.code",
      "t.code",
      "o.code",
      "s.code, { distinct",
      "h.code",
      "w.code",
      "d.code",
      "e.code",
      "a.code",
      "b.code",
    ];
    const codes = renameTargets(file, positionOf(file, declaration, "code"));
    for (const site of sites) expectSite(codes, file, site, "code");
    expectSite(renameTargets(file, positionOf(file, "a.code", "code")), file, declaration, "code");
  });

  test("custom column ↔ class values; polymorphic ref column ↔ `ref` picker", () => {
    const price = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "price: Cents", "price")
    );
    expectSite(price, fixture("queries.ts"), "{ price: new Money(100) }", "price");
    expectSite(price, fixture("queries.ts"), "b.price.gt(new Money(100))", "price");
    const money = renameTargets(
      fixture("columns.ts"),
      positionOf(fixture("columns.ts"), "export class Money", "Money")
    );
    expectSite(money, fixture("columns.ts"), "Schema.instanceOf(Money)", "Money");
    expectSite(money, fixture("queries.ts"), "{ price: new Money(100) }", "Money");
    const coverRef = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "coverRef: Column.Nullable", "coverRef")
    );
    expectSite(coverRef, fixture("Book.ts"), "ref: () => this.coverRef", "coverRef");
    // and back from the `ref` picker and from a class value
    const fromRef = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "ref: () => this.coverRef", "coverRef")
    );
    expectSite(fromRef, fixture("Book.ts"), "coverRef: Column.Nullable", "coverRef");
    // the member reaches the `ref` reader's receiver; `ref` itself is the
    // handle's own member and names nothing of the model
    const cover = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "cover = Association", "cover")
    );
    expectSite(cover, fixture("usage.ts"), "book.cover.ref", "cover");
    const fromValue = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "b.price.gt(new Money(100))", "Money")
    );
    expectSite(fromValue, fixture("columns.ts"), "export class Money", "Money");
  });

  test("association ↔ aggregate demands, served verbs, loaded reads, Preload.fn, deep and scoped include keys", () => {
    const books = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "books = Association.hasMany", "books")
    );
    // the demand key and the served verb on the loaded record
    expectSite(books, fixture("queries.ts"), "books: Preload.aggregate(Book, (p) => p.max", "books");
    expectSite(books, fixture("queries.ts"), "author.books.max((b) => b.rating)", "books");
    expectSite(books, fixture("queries.ts"), ".books.recent().count()", "books");
    // a filtered count in the expression builder
    expectSite(books, fixture("queries.ts"), "a.books.count((b)", "books");
    // loaded reads through Preload.Resolved and Preload.fn
    expectSite(books, fixture("queries.ts"), "=> author.books;", "books");
    expectSite(books, fixture("queries.ts"), "(author) => author.books.length", "books");
    expectSite(books, fixture("queries.ts"), ".first())!.books[0]!.author", "books");
    // the branch key of a scoped include
    expectSite(books, fixture("queries.ts"), "{ books: Model.scoped(Book.scopes.recent, { tags: {} }) }", "books");
    const tags = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "tags = Association.hasMany", "tags")
    );
    // include keys at depth, and under Model.scoped's children
    expectSite(tags, fixture("queries.ts"), "{ books: { tags: {}, taggings: { tag: {} } } }", "tags");
    expectSite(tags, fixture("queries.ts"), "Model.scoped(Book.scopes.recent, { tags: {} })", "tags");
    const taggings = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "taggings = Association.hasMany", "taggings")
    );
    expectSite(taggings, fixture("queries.ts"), "taggings: { tag: {} }", "taggings");
    expectSite(taggings, fixture("queries.ts"), "taggingCount: b.taggings.count()", "taggings");
    const tag = renameTargets(
      fixture("Tagging.ts"),
      positionOf(fixture("Tagging.ts"), "tag = Association.belongsTo(Tag)", "tag")
    );
    expectSite(tag, fixture("queries.ts"), "{ tag: {} }", "tag");
    const author = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "author = Association.belongsTo", "author")
    );
    expectSite(author, fixture("usage.ts"), "{ author: {} },", "author");
    expectSite(author, fixture("queries.ts"), "b.author.fullName", "author");
    expectSite(author, fixture("queries.ts"), ".books[0]!.author", "author");
    // and back from a scoped child key, a served verb, and a loaded read
    const fromScopedChild = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "Model.scoped(Book.scopes.recent, { tags: {} })", "tags")
    );
    expectSite(fromScopedChild, fixture("Book.ts"), "tags = Association.hasMany", "tags");
    const fromServed = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "author.books.max((b) => b.rating)", "books")
    );
    expectSite(fromServed, fixture("Author.ts"), "books = Association.hasMany", "books");
    const fromLoaded = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), ".books[0]!.author", "author")
    );
    expectSite(fromLoaded, fixture("Book.ts"), "author = Association.belongsTo", "author");
  });

  test("scope ↔ calls inside aggregate demands and on loaded branches, scoped-include refs, chained doors; scope args", () => {
    const recent = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "recent: (q) => q.where", "recent")
    );
    expectSite(recent, fixture("queries.ts"), "(p) => p.recent().count()", "recent");
    expectSite(recent, fixture("queries.ts"), ".books.recent().count()", "recent");
    expectSite(recent, fixture("queries.ts"), "Model.scoped(Book.scopes.recent, { tags", "recent");
    expectSite(recent, fixture("queries.ts"), "Book.recent().updateAll", "recent");
    const fiction = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "fiction: Model.scope", "fiction")
    );
    expectSite(fiction, fixture("queries.ts"), "Book.fiction().first()", "fiction");
    const ratedAbove = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "ratedAbove: (q)", "ratedAbove")
    );
    expectSite(ratedAbove, fixture("queries.ts"), "Book.ratedAbove({ floor: 3 })", "ratedAbove");
    // the args object's keys, declared on the scope and typed at the call
    const floor = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "args: { floor: number }", "floor")
    );
    expectSite(floor, fixture("Book.ts"), "args.floor", "floor");
    expectSite(floor, fixture("queries.ts"), "{ floor: 3 }", "floor");
    // and back from a demand's scope call and from an args key
    const fromDemand = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "(p) => p.recent().count()", "recent")
    );
    expectSite(fromDemand, fixture("Book.ts"), "recent: (q) => q.where", "recent");
    const fromArgs = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "{ floor: 3 }", "floor")
    );
    expectSite(fromArgs, fixture("Book.ts"), "args: { floor: number }", "floor");
  });

  test("alias keys ↔ reads: aggregate entries on the group row, projection entries on the row", () => {
    const n = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "({ n: g.count()", "n")
    );
    expectSite(n, fixture("queries.ts"), ".n, fiction.top", "n");
    const top = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "top: g.max", "top")
    );
    expectSite(top, fixture("queries.ts"), "fiction.top]", "top");
    const x = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "({ x: b.title", "x")
    );
    expectSite(x, fixture("queries.ts"), "row.x,", "x");
    const taggingCount = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "taggingCount: b.taggings", "taggingCount")
    );
    expectSite(taggingCount, fixture("queries.ts"), "row.taggingCount]", "taggingCount");
    // and back from the reads
    const fromRow = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "fiction.top]", "top")
    );
    expectSite(fromRow, fixture("queries.ts"), "top: g.max", "top");
    const fromProjected = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "row.x,", "x")
    );
    expectSite(fromProjected, fixture("queries.ts"), "({ x: b.title", "x");
  });

  test("derivation and custom-condition args ↔ application literals", () => {
    const by = renameTargets(
      fixture("columns.ts"),
      positionOf(fixture("columns.ts"), "<{ by: number }>", "by")
    );
    expectSite(by, fixture("queries.ts"), "{ by: 2 }", "by");
    const min = renameTargets(
      fixture("columns.ts"),
      positionOf(fixture("columns.ts"), "<{ min: number }>", "min")
    );
    expectSite(min, fixture("queries.ts"), "{ min: 3 }", "min");
    const back = renameTargets(
      fixture("queries.ts"),
      positionOf(fixture("queries.ts"), "{ by: 2 }", "by")
    );
    expectSite(back, fixture("columns.ts"), "<{ by: number }>", "by");
  });

  test("json column and field ↔ at() inside pluck; model class ↔ demand and spec anchors", () => {
    const stats = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "stats: Column.Json", "stats")
    );
    expectSite(stats, fixture("queries.ts"), "Book.pluck((b) => b.stats.at", "stats");
    expectSite(stats, fixture("queries.ts"), "toJSON().stats.pages", "stats");
    const pages = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "pages: Schema.Number", "pages")
    );
    expectSite(pages, fixture("queries.ts"), "b.stats.at((f) => f.pages));", "pages");
    const book = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "class Book extends", "Book")
    );
    expectSite(book, fixture("queries.ts"), "Preload.aggregate(Book, (p) => p.max", "Book");
    expectSite(book, fixture("Author.ts"), "hasOne(Book, {", "Book");
    const author = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "class Author extends", "Author")
    );
    expectSite(author, fixture("queries.ts"), "Preload.spec(Author, { books: {} }), (author)", "Author");
    expectSite(author, fixture("queries.ts"), "} satisfies Model.Includes<Author>;\nexport const topRating", "Author");
  });

  // ----------------------------------------------------------------------
  // Write-side surfaces (fixtures/writes.ts, the Author fixture's generate
  // block and hook): payload keys on every verb, slot keys, the branded
  // inline forms, handle create, the pickers, generation and hooks.

  test("column ↔ payload keys on create, update, upsert, insertAll, findOrCreateBy, Target.values and Target.changes, handle create", () => {
    const title = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "title: Column.String", "title")
    );
    expectSite(title, fixture("writes.ts"), 'Book.create({ title: "t"', "title");
    expectSite(title, fixture("writes.ts"), 'Book.values({ title: "nested"', "title");
    expectSite(title, fixture("writes.ts"), 'update({ title: "u"', "title");
    expectSite(title, fixture("writes.ts"), 'books.create({ title: "h"', "title");
    expectSite(title, fixture("writes.ts"), '{ id: 1, title: "t"', "title");
    const rating = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "rating: Column.Int32", "rating")
    );
    // the upsert `update` picker
    expectSite(rating, fixture("writes.ts"), "update: (b) => [b.rating]", "rating");
    const fullName = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "fullName: Column.String", "fullName")
    );
    expectSite(fullName, fixture("writes.ts"), 'Author.changes({ fullName: "b" })', "fullName");
    expectSite(fullName, fixture("writes.ts"), 'findOrCreateBy({ fullName: "a" }', "fullName");
    expectSite(fullName, fixture("writes.ts"), 'insertAll([{ fullName: "a"', "fullName");
    expectSite(fullName, fixture("writes.ts"), 'Author.create({\n    fullName: "a"', "fullName");
    // and back from a payload key to the column
    const back = renameTargets(
      fixture("writes.ts"),
      positionOf(fixture("writes.ts"), 'update({ title: "u"', "title")
    );
    expectSite(back, fixture("Book.ts"), "title: Column.String", "title");
  });

  test("column ↔ .generate block key and draft read, hook context and patch; association ↔ slot keys and handle create", () => {
    const slug = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "slug: Column.String", "slug")
    );
    // the block key, the hook's patch literal, and a payload key
    expectSite(slug, fixture("Author.ts"), "slug: (draft) =>", "slug");
    expectSite(slug, fixture("Author.ts"), "draft.patch({ slug:", "slug");
    expectSite(slug, fixture("writes.ts"), '{ slug: "a" }', "slug");
    const fullName = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "fullName: Column.String", "fullName")
    );
    // the draft read inside the generator, and the hook's `changes` read
    expectSite(fullName, fixture("Author.ts"), "draft.fullName.toLowerCase()", "fullName");
    expectSite(fullName, fixture("Author.ts"), "changes.fullName === undefined", "fullName");
    expectSite(fullName, fixture("Author.ts"), "changes.fullName.toLowerCase()", "fullName");
    // association slot keys in payloads, and the handle
    const books = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "books = Association.hasMany", "books")
    );
    expectSite(books, fixture("writes.ts"), "books: [Book.values(", "books");
    expectSite(books, fixture("writes.ts"), ".books.create({", "books");
    const author = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "author = Association.belongsTo", "author")
    );
    expectSite(author, fixture("writes.ts"), "author: Author.changes(", "author");
    // and back from the block key
    const back = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "slug: (draft) =>", "slug")
    );
    expectSite(back, fixture("Author.ts"), "slug: Column.String", "slug");
  });

  // What does NOT rename, and why. This list is the one place that says so;
  // every surface here is either bound by name on purpose, or linked by a
  // type outside this package. A stale name in any of them is loud: refused
  // by name at reflection, or a compile error.
  //
  // Name-bound by design:
  // - Convention bindings: a polymorphic member's `<member>Type` /
  //   `<member>Id` / `<member>Ref` columns and belongsTo's `<member>Id`
  //   default (the has side has no convention: it names its inverse).
  //   Renaming a member does not reach them; a stale binding is refused by
  //   name at reflection, and the pickers (`foreignKey`, `type`/`id`,
  //   `ref`) are the rename-safe form. The spread's own keys are property
  //   keys and rename (pinned above).
  // - Wire identities: `Derivation.define("rename.twice", ...)`,
  //   `Condition.custom("rename.longerThan")`, scope names as they travel to
  //   a backend (forwarded scopes), and a model naming itself in
  //   `Model.define("Book", "books", ...)`.
  // - Database space: `Condition.native`'s table string, the `.query`
  //   anchor, `Column.dbType`.
  //
  // Linked outside this package (not fixable in core):
  // - Type-literal positions: a hand-written demand
  //   (`Preload.Resolved<typeof Author, { books: {} }>`) and
  //   `narrow<{ genre: "fiction" }>()`. Type-literal keys are not part of
  //   the rename group in TS 6; a stale key violates the constraint.
  // (Two former entries are linked now and pinned above: `groups.get({ g })`
  // since record-tuple 3.1.1 types key parameters `Key & E[0]` and the
  // bucket key maps homomorphically over the pick; a record's json value and
  // its `toJSON` form since effect 4 stable maps `Schema.Struct`'s Type and
  // Encoded over `keyof F`.)
  // - `Model.scoped(expr, children)` built standalone, outside any
  //   `includes` / `satisfies Model.Includes` / `Preload.spec` context: the
  //   children have no contextual target, like any free-floating spec
  //   literal, and the include site checks them. In context they are
  //   pinned above.
});
