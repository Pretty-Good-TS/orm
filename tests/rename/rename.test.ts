import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

// The guardrail for the rename invariants (homomorphic mapped types,
// contextual intersections, no string keys): drives the real language
// service's findRenameLocations over fixture files and asserts that renaming
// a declaration reaches every site kind that must co-rename. tsc alone cannot
// catch rename breakage.

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => join(here, "fixtures", name);
const FILES = ["Author.ts", "Book.ts", "Tag.ts", "Tagging.ts", "usage.ts"].map(
  fixture,
);

let service: ts.LanguageService;

beforeAll(() => {
  const configPath = join(here, "../../tsconfig.json");
  const config = ts.parseJsonConfigFileContent(
    ts.readConfigFile(configPath, ts.sys.readFile).config,
    ts.sys,
    join(here, "../.."),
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
      location.textSpan.start + location.textSpan.length,
    ),
  }));
};

const expectSite = (
  targets: ReturnType<typeof renameTargets>,
  file: string,
  search: string,
  needle: string,
) => {
  const start = positionOf(file, search, needle);
  const hit = targets.find(
    (target) => target.file === file && target.start === start,
  );
  expect(
    hit,
    `rename did not reach ${file} @ "${search}" (offset ${start})`,
  ).toBeDefined();
  expect(hit!.text).toBe(needle);
};

describe("rename propagation", () => {
  it("association declaration ↔ inverse selector ↔ include literals ↔ demand literals", () => {
    const targets = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "books = Model.hasMany", "books"),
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
      "books",
    );
    // a Model.Preload spec literal (the composable-spec pattern)
    expectSite(
      targets,
      fixture("usage.ts"),
      "Model.Preload.spec(Author, { books: {} }, spec)",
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

  it("inverse selector renames back to the declaration", () => {
    const targets = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "(a) => a.books", "books"),
    );
    expectSite(targets, fixture("Author.ts"), "books = Model.hasMany", "books");
  });

  it("polymorphic member ↔ `as` selector ↔ include literals", () => {
    const targets = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "owner = Model.belongsTo", "owner"),
    );
    // the has side's `as` selector
    expectSite(targets, fixture("Author.ts"), "(b) => b.owner", "owner");
    // the include spec literal
    expectSite(targets, fixture("usage.ts"), "{ owner: {} }", "owner");
    // and back from the selector
    const back = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "(b) => b.owner", "owner"),
    );
    expectSite(back, fixture("Book.ts"), "owner = Model.belongsTo", "owner");
  });

  it("scope definition ↔ scope refs in preload specs ↔ scope calls", () => {
    const targets = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "recent: (q) => q.where", "recent"),
    );
    // the ref in the shared spec
    expectSite(targets, fixture("usage.ts"), "Book.scopes.recent", "recent");
    // the chained call
    expectSite(targets, fixture("usage.ts"), ".recent()", "recent");
  });

  it("scope ref renames back to the definition", () => {
    const targets = renameTargets(
      fixture("usage.ts"),
      positionOf(fixture("usage.ts"), "Book.scopes.recent", "recent"),
    );
    expectSite(targets, fixture("Book.ts"), "recent: (q) => q.where", "recent");
    expectSite(targets, fixture("usage.ts"), ".recent()", "recent");
  });

  it("column definition ↔ where criteria keys ↔ expression-builder refs", () => {
    const title = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "title: Model.String", "title"),
    );
    expectSite(title, fixture("usage.ts"), '{ title: "t", genre:', "title");
    expectSite(title, fixture("Book.ts"), '{ title: "x" }', "title");
    // Model.cols refs co-rename: they are property accesses, not strings
    expectSite(title, fixture("usage.ts"), "Book.cols.title", "title");

    const fullName = renameTargets(
      fixture("Author.ts"),
      positionOf(fixture("Author.ts"), "fullName: Model.String", "fullName"),
    );
    expectSite(fullName, fixture("Author.ts"), "a.fullName.like", "fullName");
    // ...including through an aliased occurrence (Model.alias(...).cols)
    expectSite(
      fullName,
      fixture("usage.ts"),
      'alias("a").cols.fullName',
      "fullName",
    );
  });

  it("through declaration ↔ include literals; source member ↔ source selector", () => {
    // the through member's name reaches include-spec literals like any branch
    const tags = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "tags = Model.hasMany", "tags"),
    );
    expectSite(tags, fixture("usage.ts"), "{ tags: {} }", "tags");
    // the source selector is a property access on the join model's member —
    // renaming the belongsTo reaches it (a string `source: "tag"` never would)
    const tag = renameTargets(
      fixture("Tagging.ts"),
      positionOf(fixture("Tagging.ts"), "tag = Model.belongsTo(Tag,", "tag"),
    );
    expectSite(tag, fixture("Book.ts"), "source: (t) => t.tag", "tag");
    // and back from the selector to the declaration
    const back = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "source: (t) => t.tag", "tag"),
    );
    expectSite(back, fixture("Tagging.ts"), "tag = Model.belongsTo(Tag,", "tag");
  });

  it("literal-union column renames through criteria in scope bodies and call sites", () => {
    const targets = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "genre: Model.Literal", "genre"),
    );
    expectSite(targets, fixture("usage.ts"), 'genre: "fiction" }', "genre");
  });
});
