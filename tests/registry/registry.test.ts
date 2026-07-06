import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The fixture registers a KyselyAdapter<Database> via module augmentation and
// asserts the typed surface (see fixture/app.ts). It compiles as its own tsc
// program because the augmentation merges program-wide: the main suite
// configures FakeAdapters, which a KyselyAdapter registration would
// (correctly) reject. `@ts-expect-error` inside the fixture covers the
// negative space — tsc fails on unused directives, so a vacuous pass is
// impossible.
describe("adapter registry", () => {
  it("the augmentation fixture typechecks as its own program", () => {
    const root = fileURLToPath(new URL("../..", import.meta.url));
    expect(() =>
      execFileSync(
        process.execPath,
        ["node_modules/typescript/bin/tsc", "-p", "tests/registry/fixture"],
        { cwd: root, encoding: "utf8", stdio: "pipe" },
      ),
    ).not.toThrow();
  });
});
