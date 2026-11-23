import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * The client core runs on every platform, so its sources import Effect, the
 * SDK and each other, and nothing else. A platform adapter lives in the app
 * that owns the platform, never here.
 */
const ALLOWED = [/^\./u, /^effect(?:\/|$)/u, /^@maiaos\/sdk(?:\/|$)/u];

const SPECIFIERS = [
  /\bfrom\s*["']([^"']+)["']/gu,
  /\bimport\s*["']([^"']+)["']/gu,
  /\bimport\(\s*["']([^"']+)["']\s*\)/gu,
  /\brequire\(\s*["']([^"']+)["']\s*\)/gu,
];

const withoutComments = (source: string) =>
  source.replaceAll(/\/\*[\s\S]*?\*\//gu, "").replaceAll(/^\s*\/\/.*$/gmu, "");

/** Every module a source imports, exports from, requires or loads dynamically. */
const specifiersOf = (source: string): readonly string[] =>
  SPECIFIERS.flatMap((pattern) =>
    [...withoutComments(source).matchAll(pattern)].flatMap(([, specifier]) =>
      specifier === undefined ? [] : [specifier],
    ),
  );

/** The imports a source may not make. */
const forbiddenIn = (source: string): readonly string[] =>
  specifiersOf(source).filter(
    (specifier) => !ALLOWED.some((allowed) => allowed.test(specifier)),
  );

const SRC = fileURLToPath(new URL("../src", import.meta.url));

const isScanned = (path: string) =>
  path.endsWith(".ts") &&
  !path.endsWith(".test.ts") &&
  !path.endsWith(".d.ts") &&
  !path.startsWith("testing/");

const sourcesUnder = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sourcesUnder(join(directory, entry.name))
      : [join(directory, entry.name)],
  );

void test("the core imports only effect, the SDK and itself", () => {
  const files = sourcesUnder(SRC)
    .map((path) => relative(SRC, path))
    .filter(isScanned);
  assert.ok(files.length > 50, `scanned ${String(files.length)} sources`);
  const violations = files.flatMap((file) =>
    forbiddenIn(readFileSync(join(SRC, file), "utf8")).map(
      (specifier) => `${file} imports ${specifier}`,
    ),
  );
  assert.deepEqual(violations, []);
});

void test("the scan flags every platform import form and allows the core's own", () => {
  [
    "node:fs",
    "node:path",
    "react",
    "react-native",
    "@tauri-apps/api",
    "expo-secure-store",
    "expo",
    "effect-extra",
    "@maiaos/sdk-extra",
    "@effect/platform-node",
  ].forEach((specifier) => {
    [
      `import { value } from "${specifier}";`,
      `export * from "${specifier}";`,
      `import "${specifier}";`,
      `await import("${specifier}");`,
      `require("${specifier}");`,
    ].forEach((source) => {
      assert.deepEqual(forbiddenIn(source), [specifier], source);
    });
  });
  assert.deepEqual(
    forbiddenIn(
      [
        'import { Effect } from "effect";',
        'import { TestClock } from "effect/testing";',
        'import type { NodeChange } from "@maiaos/sdk";',
        'import { value } from "../records/index.js";',
        'import { other } from "./other.js";',
        "import {",
        "  first,",
        "  second,",
        '} from "./multi-line.js";',
      ].join("\n"),
    ),
    [],
  );
});

void test("the scan reads past comments and across lines", () => {
  assert.deepEqual(
    forbiddenIn(
      [
        "/** Example: import { value } from 'react'; */",
        "// import { other } from 'node:fs';",
        "import {",
        "  first,",
        "  second,",
        '} from "react-native";',
      ].join("\n"),
    ),
    ["react-native"],
  );
});
