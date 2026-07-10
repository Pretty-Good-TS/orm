import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// The Phase 5 exit criterion, automated: the CORE entry point must be
// isomorphic — no Node-only imports, no kysely, no babel — anywhere in its
// transitive import graph. (The kysely adapter and the babel transform are
// separate entry points precisely so this stays true.)
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Comments stripped so an `import("./X.js")` in a doc comment doesn't count.
const sourceFor = (file: string) =>
  readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");

const importSpecifiers = (source: string): string[] => {
  const out: string[] = [];
  for (const match of source.matchAll(
    /(?:^|\n)\s*(?:import|export)\s+([^"'\n]*?)from\s+["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|(?:^|\n)\s*import\s+["']([^"']+)["']/g
  )) {
    // `import type` / `export type` are erased before runtime — they are not
    // part of the graph this test guards (e.g. Reflect's Case type import).
    if (match[2] !== undefined && /^type\s/.test(match[1]!.trim())) continue;
    out.push((match[2] ?? match[3] ?? match[4])!);
  }
  return out;
};

const resolveLocal = (from: string, specifier: string): string => {
  const base = resolve(dirname(from), specifier);
  return base.replace(/\.mjs$/, ".mts").replace(/\.js$/, ".ts");
};

describe("core isomorphism", () => {
  test("the core import graph has no Node-only, kysely, or babel imports", () => {
    const banned = new Set([
      ...builtinModules,
      ...builtinModules.map((name) => `node:${name}`),
    ]);
    const seen = new Set<string>();
    const externals = new Map<string, string>();
    const queue = [join(root, "src/index.ts")];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const specifier of importSpecifiers(sourceFor(file))) {
        if (specifier.startsWith("."))
          queue.push(resolveLocal(file, specifier));
        else externals.set(specifier, file);
      }
    }
    // sanity: the graph was actually walked
    expect(seen.size).toBeGreaterThan(10);
    for (const [specifier, importer] of externals) {
      expect(banned.has(specifier), `${importer} imports ${specifier}`).toBe(
        false
      );
      expect(specifier, `${importer} imports ${specifier}`).not.toMatch(
        /^(kysely|@babel\/)/
      );
    }
    // the intended external dependencies of the core, and no others:
    // effect (a dependency), record-tuple (a REQUIRED peer — grouping
    // results are RecordTuple.Maps; see aggregation.md's dependency shape),
    // and temporal-polyfill (a dependency until the minimum Node version
    // reaches 26 — see src/query/Temporal.ts). All are isomorphic packages.
    // Compared at PACKAGE granularity (subpath imports like
    // effect/SchemaIssue are the same dependency).
    const packageOf = (specifier: string) =>
      specifier.startsWith("@")
        ? specifier.split("/").slice(0, 2).join("/")
        : specifier.split("/")[0]!;
    expect([...new Set([...externals.keys()].map(packageOf))].sort()).toEqual([
      "effect",
      "record-tuple",
      "temporal-polyfill",
    ]);
  });
});
