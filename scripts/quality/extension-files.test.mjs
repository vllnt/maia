import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import { checkExtensionFiles, extensionFindings } from "./extension-files.mjs";

const folder = "extensions/maia/board";
const views = ["views/board.json"];
const manifest = JSON.stringify({ id: "maia.board", views });
const files = [
  "extension.json",
  "extension.test.ts",
  "views/board.json",
  "views/board.test.ts",
];

/** @param {Readonly<{ files?: ReadonlyArray<string>; manifest?: string }>} change */
const findings = (change) =>
  extensionFindings({ files, folder, manifest, ...change });

void test("an extension that holds what it declares passes", () => {
  assert.deepEqual(findings({}), []);
});

void test("an undeclared file fails and names the manifest to list it in", () => {
  assert.deepEqual(findings({ files: [...files, "views/extra.ts"] }), [
    `${folder}/views/extra.ts: is not declared; list it under "views" in ${folder}/extension.json, or remove it`,
  ]);
});

void test("a view path without the .json extension fails and names the fix", () => {
  assert.deepEqual(
    findings({
      files: ["extension.json", "extension.test.ts", "views/board"],
      manifest: JSON.stringify({ id: "maia.board", views: ["views/board"] }),
    }),
    [
      `${folder}/extension.json: declares the view "views/board"; name a .json file in the extension's folder other than extension.json`,
    ],
  );
});

void test("the manifest listed as its own view, in any case, fails and names the fix", () => {
  const views = ["extension.json", "Extension.json"];
  assert.deepEqual(
    views.map((view) =>
      findings({
        files: ["extension.json", "extension.test.ts"],
        manifest: JSON.stringify({ id: "maia.board", views: [view] }),
      }),
    ),
    views.map((view) => [
      `${folder}/extension.json: declares the view "${view}"; name a .json file in the extension's folder other than extension.json`,
    ]),
  );
});

void test("a missing test, view or manifest test fails and names the fix", () => {
  assert.deepEqual(findings({ files: ["extension.json"] }), [
    `${folder}/extension.test.ts: is missing; add the test of extension.json`,
    `${folder}/views/board.json: is missing; add it, or remove it from "views" in extension.json`,
    `${folder}/views/board.test.ts: is missing; add the test of views/board.json beside it`,
  ]);
});

void test("a missing or malformed manifest fails before the files are compared", () => {
  assert.deepEqual(findings({ files: files.slice(1) }), [
    `${folder}/extension.json: is missing; add it with the extension's id and the views it declares`,
  ]);
  ["{", "[]", "null"].forEach((text) => {
    assert.deepEqual(findings({ manifest: text }), [
      `${folder}/extension.json: is not a JSON object; declare its id and views`,
    ]);
  });
  assert.deepEqual(
    findings({ manifest: JSON.stringify({ id: "board", views }) }),
    [`${folder}/extension.json: names id "board"; name it "maia.board"`],
  );
  [[], [1]].forEach((declared) => {
    assert.deepEqual(
      findings({
        manifest: JSON.stringify({ id: "maia.board", views: declared }),
      }),
      [
        `${folder}/extension.json: declares no views; list each view file under "views"`,
      ],
    );
  });
});

/** @param {Readonly<Record<string, string>>} tree @param {(root: string) => void} run */
const withTree = (tree, run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-extension-files-"));
  try {
    Object.entries(tree).forEach(([path, text]) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    });
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("the check walks every extension and skips the package's own files and output", () => {
  withTree(
    {
      [`${folder}/extension.json`]: manifest,
      [`${folder}/extension.test.ts`]: "",
      [`${folder}/views/board.json`]: "{}",
      [`${folder}/views/board.test.ts`]: "",
      [`${folder}/views/stray.ts`]: "",
      "extensions/.turbo/log.txt": "",
      "extensions/coverage/lcov-report/index.js": "",
      "extensions/maia/broken/extension.json": "{",
      "extensions/maia/empty/views/board.json": "{}",
      "extensions/maia/loose.ts": "",
      "extensions/node_modules/dep/index.js": "",
      "extensions/package.json": "{}",
    },
    (root) => {
      assert.deepEqual(checkExtensionFiles(root), [
        `${folder}/views/stray.ts: is not declared; list it under "views" in ${folder}/extension.json, or remove it`,
        "extensions/maia/broken/extension.json: is not a JSON object; declare its id and views",
        "extensions/maia/empty/extension.json: is missing; add it with the extension's id and the views it declares",
        "extensions/maia/loose.ts: sits outside an extension; move it into extensions/maia/<name>/",
      ]);
    },
  );
  withTree({}, (root) => {
    assert.deepEqual(checkExtensionFiles(root), []);
  });
});

void test("the repository's extensions hold what they declare", () => {
  assert.deepEqual(checkExtensionFiles(repositoryRoot), []);
});
