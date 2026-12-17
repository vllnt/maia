import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { compareSurfaces, readPublicSurface } from "./public-surface.mjs";

const manifest = (/** @type {string} */ utility) =>
  JSON.stringify({
    exports: {
      ".": { import: "./dist/index.js", types: "./dist/index.d.ts" },
      "./utility": {
        import: `./dist/${utility}/index.js`,
        types: `./dist/${utility}/index.d.ts`,
      },
    },
    name: "@example/library",
    type: "module",
  });

const sources = (
  /** @type {string} */ utility,
  /** @type {string} */ limit = "number",
) => ({
  [`packages/library/src/${utility}/index.ts`]: [
    `export interface Range { readonly from: number; readonly to: ${limit} }`,
    "export const clamp = (value: number, range: Range): number => Math.min(Math.max(value, range.from), Number(range.to));",
    "",
  ].join("\n"),
  "apps/private/package.json": JSON.stringify({
    exports: { ".": "./dist/index.js" },
    name: "@example/app",
    private: true,
  }),
  "packages/library/package.json": manifest(utility),
  "packages/library/src/index.ts": `export { clamp, type Range } from "./${utility}/index.js";\nexport const name = "library";\n`,
});

/** Reads the surface of a throwaway repository. @param {Readonly<Record<string, string>>} files */
const surfaceOf = (files) => {
  const root = mkdtempSync(join(tmpdir(), "public-surface-"));
  try {
    Object.entries(files).forEach(([file, text]) => {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    });
    return readPublicSurface(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("moving the files behind an export key keeps the surface identical, and private packages are left out", () => {
  const before = surfaceOf(sources("utility"));
  assert.deepEqual(Object.keys(before), ["@example/library"]);
  assert.deepEqual(Object.keys(before["@example/library"] ?? {}), [
    ".",
    "./utility",
  ]);
  assert.deepEqual(
    compareSurfaces(before, surfaceOf(sources("resources/utility"))),
    [],
  );
});

void test("a retyped or removed public name is reported", () => {
  const before = surfaceOf(sources("utility"));
  const retyped = compareSurfaces(
    before,
    surfaceOf(sources("utility", "string")),
  );
  assert.equal(retyped.length, 2);
  assert.match(
    retyped[0] ?? "",
    /^@example\/library "\.": Range changed \(type \w+ -> type \w+\)$/u,
  );
  assert.match(
    retyped[1] ?? "",
    /^@example\/library "\.\/utility": Range changed/u,
  );

  const removed = sources("utility");
  removed["packages/library/src/index.ts"] =
    'export { clamp, type Range } from "./utility/index.js";\n';
  assert.deepEqual(compareSurfaces(before, surfaceOf(removed)), [
    '@example/library ".": name removed',
  ]);
});

void test("an export map the move did not rewrite fails, naming the key", () => {
  const stale = {
    ...sources("resources/utility"),
    "packages/library/package.json": manifest("utility"),
  };
  assert.throws(
    () => surfaceOf(stale),
    /@example\/library: export "\.\/utility" names no source file/u,
  );
});

void test("an added or removed export key is reported", () => {
  assert.deepEqual(
    compareSurfaces(
      { "@example/library": { ".": {}, "./old": {} } },
      { "@example/library": { ".": {}, "./new": {} } },
    ),
    [
      '@example/library "./new": export added',
      '@example/library "./old": export removed',
    ],
  );
});
