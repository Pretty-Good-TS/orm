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
const FILES = ["Author.ts", "Book.ts", "Tag.ts", "Tagging.ts", "usage.ts"].map(
  fixture
);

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

describe("rename propagation", () => {
  test("association declaration ↔ inverse selector ↔ include literals ↔ demand literals", () => {
    const targets = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "books = Association.hasMany", "books")
    );
    // inverse selector on the belongsTo side
    expectSite(targets, fixture("Book.ts"), "(a) => a.books", "books");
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
    // an existence filter in the expression builder (WhereRefs projection)
    expectSite(targets, fixture("usage.ts"), "a.books.some", "books");
    // NOT asserted: the hand-written TYPE-literal demand (`Preloaded<...,
    // { books: {} }>` in serialize). Type-literal keys are not part of the
    // rename group in TS 6 — but a stale demand key violates the Includes
    // constraint, so the miss is a loud compile error, never silent. The
    // rename-safe idiom for demands is the shared spec constant
    // (`satisfies Model.Includes<...>` + `typeof spec`), asserted above.
  });

  test("inverse selector renames back to the declaration", () => {
    const targets = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "(a) => a.books", "books")
    );
    expectSite(targets, fixture("Author.ts"), "books = Association.hasMany", "books");
  });

  test("polymorphic member ↔ `as` selector ↔ include literals", () => {
    const targets = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "owner = Association.belongsTo", "owner")
    );
    // the has side's `as` selector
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
      positionOf(fixture("Tagging.ts"), "tag = Association.belongsTo(Tag,", "tag")
    );
    expectSite(tag, fixture("Book.ts"), "(t) => [t.book, t.tag]", "tag");
    const book = renameTargets(
      fixture("Tagging.ts"),
      positionOf(fixture("Tagging.ts"), "book = Association.belongsTo(Book,", "book")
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
      "tag = Association.belongsTo(Tag,",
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
});
