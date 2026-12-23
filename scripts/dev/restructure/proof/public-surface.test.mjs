import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { initializeFixtureRepository } from "../../../lib/process.mjs";

import {
  beforeTheMove,
  compareSurfaces,
  readPublicSurface,
} from "./public-surface.mjs";

const folder = "packages/library";

/** @param {string} utility the folder the utility lives in */
const manifest = (utility, extra = {}) =>
  JSON.stringify({
    bin: { library: `./dist/${utility}/index.js` },
    exports: {
      ".": { import: "./dist/index.js", types: "./dist/index.d.ts" },
      "./utility": {
        import: `./dist/${utility}/index.js`,
        types: `./dist/${utility}/index.d.ts`,
      },
    },
    name: "@example/library",
    type: "module",
    ...extra,
  });

const build = JSON.stringify({
  compilerOptions: {
    declaration: true,
    module: "nodenext",
    moduleResolution: "nodenext",
    outDir: "dist",
    rootDir: "src",
    skipLibCheck: true,
    strict: true,
    target: "es2022",
    types: [],
  },
  include: ["src/**/*.ts"],
});

const utilitySource = [
  "export interface Range { readonly from: number; readonly to: number }",
  "export class Clamp { constructor(readonly range: Range) {} }",
  "export const clamp = (value: number, range: Range): number => Math.min(Math.max(value, range.from), range.to);",
  "",
].join("\n");

/**
 * A repository with one published package and one private package.
 * @param {string} utility @param {Readonly<{ index?: string; source?: string }>} [change]
 */
const repository = (utility, change = {}) => ({
  [`${folder}/package.json`]: manifest(utility),
  [`${folder}/src/${utility}/index.ts`]: change.source ?? utilitySource,
  [`${folder}/src/index.ts`]:
    change.index ??
    `export { clamp, Clamp, type Range } from "./${utility}/index.js";\nexport const name = "library";\n`,
  [`${folder}/tsconfig.build.json`]: build,
  "apps/private/package.json": JSON.stringify({
    exports: { ".": "./dist/index.js" },
    name: "@example/app",
    private: true,
  }),
});

/**
 * Reads the surface of a throwaway repository.
 * @param {Readonly<Record<string, string>>} files @param {ReadonlyArray<readonly [string, string]>} [pairs]
 */
const surfaceOf = (files, pairs = []) => {
  const root = mkdtempSync(join(tmpdir(), "public-surface-"));
  try {
    initializeFixtureRepository(root);
    Object.entries(files).forEach(([file, text]) => {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    });
    return readPublicSurface(root, beforeTheMove(pairs));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

const before = surfaceOf(repository("utility"));
const moved = /** @type {const} */ ([
  [
    `${folder}/src/utility/index.ts`,
    `${folder}/src/resources/utility/index.ts`,
  ],
]);

/** @param {Readonly<{ index?: string; source?: string }>} change */
const changed = (change) =>
  compareSurfaces(before, surfaceOf(repository("utility", change)));

void test("a pure move compares equal through its path map, and private packages are left out", () => {
  assert.deepEqual(Object.keys(before), ["@example/library"]);
  assert.deepEqual(Object.keys(before["@example/library"]?.files ?? {}), [
    `${folder}/src/index.ts .d.ts`,
    `${folder}/src/index.ts .js`,
    `${folder}/src/utility/index.ts .d.ts`,
    `${folder}/src/utility/index.ts .js`,
  ]);
  assert.deepEqual(
    compareSurfaces(before, surfaceOf(repository("resources/utility"), moved)),
    [],
  );
  assert.equal(
    compareSurfaces(before, surfaceOf(repository("resources/utility"))).length,
    9,
    "without the path map, three entries, four files and both index files differ",
  );
});

void test("a runtime export turned type-only is reported", () => {
  assert.deepEqual(
    changed({
      index: `export { clamp, type Clamp, type Range } from "./utility/index.js";\nexport const name = "library";\n`,
    }),
    [
      `@example/library emits ${folder}/src/index.ts .d.ts: changed`,
      `@example/library emits ${folder}/src/index.ts .js: changed`,
    ],
  );
});

void test("a type change no name reveals is reported: readonly, a constructor parameter", () => {
  const expected = [
    `@example/library emits ${folder}/src/utility/index.ts .d.ts: changed`,
  ];
  assert.deepEqual(
    changed({ source: utilitySource.replace("readonly from", "from") }),
    expected,
  );
  assert.deepEqual(
    changed({
      source: utilitySource.replace(
        "constructor(readonly range: Range)",
        "constructor(readonly range: Range | number)",
      ),
    }),
    expected,
  );
});

void test("an entry whose conditions name different files, or no file, fails", () => {
  const split = {
    ...repository("resources/utility"),
    [`${folder}/package.json`]: JSON.stringify({
      exports: {
        "./utility": {
          import: "./dist/index.js",
          types: "./dist/resources/utility/index.d.ts",
        },
      },
      name: "@example/library",
    }),
  };
  assert.throws(
    () => surfaceOf(split),
    /the conditions of exports\["\.\/utility"\]\.import name different sources/u,
  );
  const stale = {
    ...repository("resources/utility"),
    [`${folder}/package.json`]: manifest("utility"),
  };
  assert.throws(
    () => surfaceOf(stale),
    /@example\/library: exports\["\.\/utility"\]\.import "\.\/dist\/utility\/index\.js" names no source file/u,
  );
});

void test("a nested condition that names another file than its sibling conditions fails", () => {
  const nested = {
    ...repository("resources/utility"),
    [`${folder}/package.json`]: JSON.stringify({
      exports: {
        "./utility": {
          import: { default: "./dist/index.js" },
          types: "./dist/resources/utility/index.d.ts",
        },
      },
      name: "@example/library",
    }),
  };
  assert.throws(
    () => surfaceOf(nested),
    /the conditions of exports\["\.\/utility"\]\.import\.default name different sources/u,
  );
});

void test("a folder's old place comes from a file that kept its place in it, not a renamed file or a moved test", () => {
  const back = beforeTheMove([
    ["lib/src/session/a.test.ts", "lib/src/work/session/test/a.test.ts"],
    ["lib/src/session/database.ts", "lib/src/work/session/storage.ts"],
    ["lib/src/session/index.ts", "lib/src/work/session/index.ts"],
  ]);
  assert.equal(back("lib/src/work/session"), "lib/src/session");
  assert.equal(
    back("lib/src/work/session/storage.ts"),
    "lib/src/session/database.ts",
  );
  assert.equal(back("lib/src/staying"), "lib/src/staying");
});

void test("a removed command is reported", () => {
  const files = repository("utility");
  files[`${folder}/package.json`] = manifest("utility", { bin: {} });
  assert.deepEqual(compareSurfaces(before, surfaceOf(files)), [
    "@example/library entry bin.library: removed",
  ]);
});

void test("a type error stops the proof instead of reading as any", () => {
  assert.throws(
    () =>
      surfaceOf(
        repository("utility", {
          source: `${utilitySource}export const broken: number = "text";\n`,
        }),
      ),
    /packages\/library: the build has type errors/u,
  );
});
