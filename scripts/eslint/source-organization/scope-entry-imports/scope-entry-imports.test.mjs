import assert from "node:assert/strict";
import test from "node:test";

import { describeSourceFile, diskFileSystem } from "../source-file/index.mjs";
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
        'export * as turns from "../session/turn.js";',
        'export type * as views from "../session/view.js";',
        'import turnModule = require("../session/turn.js");',
        'type Turn2 = import("../session/turn.js").Turn;',
        '// import { hidden } from "../session/turn.js";',
        'const text = "../session/turn.js";',
      ].join("\n"),
    );
    assert.equal(checkFile(scopeEntryImports, { file, root })[0]?.count, 9);
  }));

void test("reports span the specifier literal, quotes included", () =>
  withFixture((root) => {
    prepareScopes(root);
    const file = `${source}/voice/capture.ts`;
    put(root, file, 'import { turn } from "../session/turn.js";\n');
    const described = describeSourceFile(`${root}/${file}`);
    assert.ok(described);
    const [violation] = scopeEntryImports.check({
      fileSystem: diskFileSystem,
      source: described,
      text: 'import { turn } from "../session/turn.js";\n',
    });
    assert.deepEqual(violation?.reports[0]?.loc, {
      end: { column: 41, line: 1 },
      start: { column: 21, line: 1 },
    });
  }));

void test("assets, queries and existing non-code files are not scope imports", () =>
  withFixture((root) => {
    prepareScopes(root);
    put(root, `${source}/assets/model.glb`, "binary");
    assert.deepEqual(
      importsOf(root, `${source}/voice/capture.ts`, [
        "../assets/model.glb",
        "../assets/logo.svg?raw",
        "../session/data.json",
      ]),
      [],
    );
  }));

void test("the site's @/ alias resolves like a relative import", () =>
  withFixture((root) => {
    putAll(root, [
      "apps/site/lib/catalog/index.ts",
      "apps/site/lib/catalog/entries.ts",
    ]);
    const [violation] = importsOf(root, "apps/site/app/docs/page.tsx", [
      "@/lib/catalog",
      "@/lib/catalog/index.ts",
      "@/lib/catalog/entries",
      "@/components/missing",
    ]);
    assert.equal(violation?.count, 2);
    assert.match(
      violation.messages[0] ?? "",
      /^Import @\/lib\/catalog\/entries through its scope entry @\/lib\/catalog /u,
    );
  }));

const protocol = "packages/protocol/src";

/** @param {string} root */
const prepareProtocol = (root) => {
  putAll(root, [
    `${protocol}/index.ts`,
    `${protocol}/envelope/index.ts`,
    `${protocol}/envelope/envelope.ts`,
    `${protocol}/envelope/effect-schema.ts`,
    `${protocol}/envelope/policy.ts`,
    `${protocol}/session/index.ts`,
    `${protocol}/session/contract.ts`,
    `${protocol}/session/effect-schema.ts`,
  ]);
};

void test("protocol modules and tests share Effect Schema values through effect-schema.ts", () =>
  withFixture((root) => {
    prepareProtocol(root);
    [
      [`${protocol}/session/effect-schema.ts`, "../envelope/effect-schema.js"],
      [`${protocol}/session/contract.ts`, "../envelope/effect-schema.js"],
      [`${protocol}/session/contract.ts`, "./effect-schema.js"],
      [`${protocol}/session/contract.test.ts`, "../envelope/effect-schema.js"],
      [`${protocol}/index.test.ts`, "./envelope/effect-schema.js"],
    ].forEach(([file = "", specifier = ""]) => {
      assert.deepEqual(importsOf(root, file, [specifier]), [], file);
    });
  }));

void test("a protocol public entry never imports an Effect Schema entry", () =>
  withFixture((root) => {
    prepareProtocol(root);
    const [scopeIndex] = importsOf(root, `${protocol}/session/index.ts`, [
      "../envelope/effect-schema.js",
      "./effect-schema.js",
      "./contract.js",
    ]);
    assert.equal(scopeIndex?.count, 2);
    assert.equal(
      scopeIndex.messages[0],
      "A public entry must not import the private Effect entry ../envelope/effect-schema.js; export only transport-neutral contracts from index.ts so that public declarations never reach effect (docs/source-organization.md#private-effect-entries).",
    );
    assert.equal(
      importsOf(root, `${protocol}/index.ts`, [
        "./envelope/effect-schema.js",
      ])[0]?.count,
      1,
    );
  }));

void test("other protocol files stay private, and other workspaces have no Effect Schema entry", () =>
  withFixture((root) => {
    prepareProtocol(root);
    put(root, `${source}/session/effect-schema.ts`);
    const [privateFile] = importsOf(root, `${protocol}/session/contract.ts`, [
      "../envelope/policy.js",
    ]);
    assert.equal(
      privateFile?.messages[0],
      "Import ../envelope/policy.js through its scope entry ../envelope/index.js, or an Effect value through the scope's private entry ../envelope/effect-schema.js, and export what you need from there; private files stay inside their scope (docs/source-organization.md#private-effect-entries).",
    );
    const [otherWorkspace] = importsOf(root, `${source}/voice/capture.ts`, [
      "../session/effect-schema.js",
    ]);
    assert.match(
      otherWorkspace?.messages[0] ?? "",
      /^Import \.\.\/session\/effect-schema\.js through its scope entry \.\.\/session\/index\.js and export/u,
    );
  }));

const sdk = "packages/sdk/src";

/** @param {string} root */
const prepareSdk = (root) => {
  putAll(root, [
    `${sdk}/index.ts`,
    `${sdk}/hold/index.ts`,
    `${sdk}/hold/hold.ts`,
    `${sdk}/hold/effect.ts`,
    `${sdk}/request/index.ts`,
    `${sdk}/request/effect.ts`,
    `${sdk}/client/index.ts`,
    `${sdk}/client/effect.ts`,
  ]);
};

void test("SDK scopes share Effect-native operations through effect.ts", () =>
  withFixture((root) => {
    prepareSdk(root);
    [
      [`${sdk}/client/effect.ts`, "../hold/effect.js"],
      [`${sdk}/hold/effect.ts`, "../request/effect.js"],
      [`${sdk}/hold/hold.ts`, "./effect.js"],
    ].forEach(([file = "", specifier = ""]) => {
      assert.deepEqual(importsOf(root, file, [specifier]), [], file);
    });
    const [schemaStem] = importsOf(root, `${sdk}/client/effect.ts`, [
      "../hold/effect-schema.js",
    ]);
    assert.match(
      schemaStem?.messages[0] ?? "",
      /through the scope's private entry \.\.\/hold\/effect\.js,/u,
    );
  }));

void test("an SDK public entry never imports an Effect entry", () =>
  withFixture((root) => {
    prepareSdk(root);
    const [publicEntry] = importsOf(root, `${sdk}/hold/index.ts`, [
      "./effect.js",
      "../request/effect.js",
    ]);
    assert.equal(publicEntry?.count, 2);
    assert.match(
      publicEntry.messages[0] ?? "",
      /^A public entry must not import the private Effect entry \.\/effect\.js;/u,
    );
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
