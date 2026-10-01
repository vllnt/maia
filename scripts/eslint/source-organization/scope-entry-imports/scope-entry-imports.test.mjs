import assert from "node:assert/strict";
import test from "node:test";

import { checkFile, put, putAll, withFixture } from "../testing/fixture.mjs";

import { scopeEntryImports } from "./scope-entry-imports.mjs";

const source = "packages/example/src";

/** @param {string} root */
const prepareScopes = (root) => {
  putAll(root, [
    `${source}/session/index.ts`,
    `${source}/session/turn.ts`,
    `${source}/session/view.tsx`,
    `${source}/session/testing/session-fixture.ts`,
    `${source}/session/replay/index.ts`,
    `${source}/testing/database.ts`,
    `${source}/voice/capture.ts`,
  ]);
};

/** @param {string} root @param {string} file @param {ReadonlyArray<string>} specifiers */
const importsOf = (root, file, specifiers) => {
  put(
    root,
    file,
    specifiers
      .map(
        (specifier, index) =>
          `import { v${String(index)} } from "${specifier}";\n`,
      )
      .join(""),
  );
  return checkFile(scopeEntryImports, { file, root });
};

void test("same-scope, scope-entry, folder, asset and out-of-source imports pass", () =>
  withFixture((root) => {
    prepareScopes(root);
    const passing = [
      "./turn.js",
      "./view",
      "../voice/index.js",
      "../voice",
      "./replay/index.js",
      "./replay",
      "./replay/",
      "../index.js",
      "..",
      "./testing/session-fixture.js",
      "../../package.json",
      "../../scripts/build.mjs",
      "./styles.css",
      "../../../sdk/src/session/turn.js",
      "node:fs",
      "effect",
    ];
    assert.deepEqual(
      importsOf(root, `${source}/session/turn.test.ts`, passing),
      [],
    );
  }));

void test("each private file outside the scope counts once and names its entry", () =>
  withFixture((root) => {
    prepareScopes(root);
    const file = `${source}/voice/capture.ts`;
    const [violation] = importsOf(root, file, [
      "../session/turn.js",
      "../session/view",
      "../session/replay/reader.js",
      "./capture.js",
    ]);
    assert.equal(violation?.key, file);
    assert.equal(violation.count, 3);
    assert.equal(
      violation.messages[0],
      "Import ../session/turn.js through its scope entry ../session/index.js and export what you need from that index.ts; private files stay inside their scope (docs/source-organization.md#import-direction).",
    );
    assert.match(
      violation.messages[1] ?? "",
      /through its scope entry \.\.\/session and export/u,
    );
  }));

void test("parents and children reach each other only through scope entries", () =>
  withFixture((root) => {
    prepareScopes(root);
    put(root, `${source}/session/replay/reader.ts`);
    assert.equal(
      importsOf(root, `${source}/session/turn.ts`, ["./replay/reader.js"])[0]
        ?.count,
      1,
    );
    assert.equal(
      importsOf(root, `${source}/session/replay/reader.ts`, ["../turn.js"])[0]
        ?.count,
      1,
    );
  }));

void test("every import form counts, comments and strings do not", () =>
  withFixture((root) => {
    prepareScopes(root);
    const file = `${source}/voice/capture.ts`;
    put(
      root,
      file,
      [
        'import type { Turn } from "../session/turn.js";',
        'export { view } from "../session/view.js";',
        'import "../session/turn.js";',
        'const lazy = () => import("../session/turn.js");',
        'const legacy = require("../session/turn.js");',
        '// import { hidden } from "../session/turn.js";',
        'const text = "../session/turn.js";',
      ].join("\n"),
    );
    assert.equal(checkFile(scopeEntryImports, { file, root })[0]?.count, 5);
  }));

/** @type {ReadonlyArray<readonly [string, ReadonlyArray<string>, string]>} */
const supportCases = [
  [
    "session/turn.ts",
    ["./testing/session-fixture.js"],
    "Production code must not import test support",
  ],
  [
    "session/turn.test.ts",
    ["./testing/session-fixture.js", "../testing/database.js"],
    "",
  ],
  [
    "session/testing/session-fixture.ts",
    ["../turn.js", "../../testing/database.js"],
    "",
  ],
  [
    "voice/capture.test.ts",
    ["../session/testing/session-fixture.js"],
    "belongs to another scope",
  ],
];

void test("test support stays with tests, in the owning scope or an enclosing one", () =>
  withFixture((root) => {
    prepareScopes(root);
    supportCases.forEach(([file, specifiers, expected]) => {
      const [message] = importsOf(
        root,
        `${source}/${file}`,
        specifiers,
      ).flatMap((item) => item.messages);
      assert.equal(message === undefined, expected === "", file);
      assert.ok((message ?? "").includes(expected), file);
    });
  }));
