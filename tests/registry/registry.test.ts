import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Augmentations merge program-wide, so each Registry state is its own tsc
// program: `fixture` registers a KyselyAdapter<Database> over a deliberately
// NARROW schema (absent-table gating, drifted-model seam checks, the
// configure rejection); `unregistered` pins the pre-registration error
// types. The MAIN suite registers the reference kysely adapter suite-wide
// (tests/helpers/registry.ts), which is why neither negative space can live
// there. `@ts-expect-error` inside the programs covers the negative space —
// tsc fails on unused directives, so a vacuous pass is impossible.
describe("adapter registry", () => {
  const compiles = (project: string, compiler = "typescript") => {
    const root = fileURLToPath(new URL("../..", import.meta.url));
    expect(() =>
      execFileSync(
        process.execPath,
        [`node_modules/${compiler}/bin/tsc`, "-p", project],
        { cwd: root, encoding: "utf8", stdio: "pipe" }
      )
    ).not.toThrow();
  };

  test("the augmentation fixture typechecks as its own program", () => {
    compiles("tests/registry/fixture");
  });

  test("the unregistered program pins the pre-registration error types", () => {
    compiles("tests/registry/unregistered");
  });

  test("the settings program pins flipped loadedness (matcher.enabled: false)", () => {
    compiles("tests/registry/settings");
  });

  test("a non-duration-ordering dialect blocks the duration comparison surface", () => {
    compiles("tests/registry/dialect-durations");
  });

  test("a dialect without conflict targets refuses the upsert conflict option", () => {
    compiles("tests/registry/dialect-upsert");
  });

  test("a byte-comparing dialect blocks json equality until canonicalJson is declared", () => {
    compiles("tests/registry/json-undeclared");
  });

  test("a dialect without array columns refuses the array surface", () => {
    compiles("tests/registry/arrays-sqlite");
  });

  test("an adapter registered with a plugin's array columns opens it", () => {
    compiles("tests/registry/arrays-contributed");
  });

  test.each(["typescript", "@pretty-good/typescript"])(
    "tables derived from models with inverse associations and expression scopes, under %s",
    (compiler) => {
      compiles("tests/registry/derived", compiler);
    },
  );

  test.each(["typescript", "@pretty-good/typescript"])(
    "tables derived from the list of those models, under %s",
    (compiler) => {
      compiles("tests/registry/derived-list", compiler);
    },
  );

  test("declaring canonicalJson on a byte-comparing dialect opens json equality", () => {
    compiles("tests/registry/json-canonical");
  });
});
