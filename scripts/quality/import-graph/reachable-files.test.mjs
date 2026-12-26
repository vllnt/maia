import assert from "node:assert/strict";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";

import {
  checkReachableFiles,
  entriesOf,
  prunedBaseline,
  reachableFindings,
  readTexts,
  unreachableFiles,
  workspaces,
} from "./reachable-files.mjs";

const workspace = {
  directory: "services/app",
  pathStartedEntries: Object.fromEntries([
    ["services/app/src/child.ts", "spawned by path"],
  ]),
};

/** @param {ReadonlyArray<readonly [string, string]>} files */
const textsOf = (files) => new Map(files);

const manifest = JSON.stringify({ bin: { app: "./dist/bin/app.mjs" } });

void test("follows static, lazy and type imports from the package bin", () => {
  const texts = textsOf([
    ["services/app/package.json", manifest],
    [
      "services/app/src/bin/app.ts",
      `import { a } from "../a.js";\nvoid import("../lazy.js");\nimport type { T } from "../types.js";\n`,
    ],
    ["services/app/src/a.ts", `export { b } from "../scope/index.js";\n`],
    ["services/app/src/scope/index.ts", `export const b = 1;\n`],
    ["services/app/src/lazy.ts", "export {};\n"],
    ["services/app/src/types.ts", "export type T = 1;\n"],
  ]);
  assert.deepEqual(unreachableFiles(workspace, texts), []);
});

void test("reports a file only a test or testing support imports", () => {
  const texts = textsOf([
    ["services/app/package.json", manifest],
    ["services/app/src/bin/app.ts", "export {};\n"],
    ["services/app/src/orphan.ts", "export {};\n"],
    ["services/app/src/orphan.test.ts", `import "../orphan.js";\n`],
    ["services/app/src/testing/support.ts", `import "../../orphan.js";\n`],
  ]);
  assert.deepEqual(unreachableFiles(workspace, texts), [
    "services/app/src/orphan.ts",
  ]);
});

void test("counts a listed path-started entry and a script that loads dist", () => {
  const texts = textsOf([
    ["services/app/package.json", manifest],
    ["services/app/src/bin/app.ts", "export {};\n"],
    ["services/app/src/child.ts", `import "../child-helper.js";\n`],
    ["services/app/src/child-helper.ts", "export {};\n"],
    ["services/app/src/probe.ts", "export {};\n"],
    ["services/app/scripts/probe.mjs", `import "../../dist/probe.js";\n`],
  ]);
  assert.deepEqual(unreachableFiles(workspace, texts), []);
});

void test("the repository has no unreachable file outside its baseline", () => {
  assert.deepEqual(checkReachableFiles({ root: repositoryRoot }).findings, []);
});

void test("survives a file that imports another 10,000 times", () => {
  const texts = textsOf([
    ["services/app/package.json", manifest],
    ["services/app/src/bin/app.ts", 'import "../../dup.js";\n'.repeat(10_000)],
    ["services/app/src/dup.ts", "export {};\n"],
  ]);
  assert.deepEqual(unreachableFiles(workspace, texts), []);
});

void test("counts a dist file a package.json script names", () => {
  const texts = textsOf([
    [
      "services/app/package.json",
      JSON.stringify({ scripts: { probe: "node dist/tool/probe.js --x" } }),
    ],
    ["services/app/src/tool/probe.ts", `import "../../helper.js";\n`],
    ["services/app/src/helper.ts", "export {};\n"],
  ]);
  assert.deepEqual(unreachableFiles(workspace, texts), []);
});

void test("the real reader finds the entries the Node scripts name", () => {
  const texts = readTexts(repositoryRoot);
  const script = "services/node/scripts/build-executable.mjs";
  const named = [
    ...(texts.get(script) ?? "").matchAll(/dist\/([\w./-]+)\.js/gu),
  ]
    .map((match) => `services/node/src/${match[1] ?? ""}.ts`)
    .filter((path) => texts.has(path));
  assert.ok(named.length > 0, "the script names a dist file");
  const node = workspaces.find(
    ({ directory }) => directory === "services/node",
  );
  assert.ok(node);
  const entries = entriesOf(node, texts, new Set(texts.keys()));
  named.forEach((path) => {
    assert.ok(entries.includes(path), `${path} is an entry`);
  });
});

const baseline = {
  schemaVersion: /** @type {const} */ (1),
  unreachable: Object.fromEntries([
    ["services/app/src/debt.ts", "old debt"],
    ["services/app/src/fixed.ts", "was dead"],
  ]),
};
/** @param {ReadonlyArray<readonly [string, string]>} [extra] */
const ratchetTexts = (extra = []) =>
  textsOf([
    ["services/app/package.json", manifest],
    ["services/app/src/bin/app.ts", `import "../../fixed.js";\n`],
    ["services/app/src/fixed.ts", "export {};\n"],
    ["services/app/src/debt.ts", "export {};\n"],
    ...extra,
  ]);

void test("a reachable baseline entry fails until it is pruned", () => {
  const { findings } = reachableFindings(baseline, ratchetTexts(), [workspace]);
  assert.equal(findings.length, 1);
  assert.match(findings[0] ?? "", /fixed\.ts is reachable or gone.*--prune/u);
});

void test("a deleted baseline entry fails the same way", () => {
  const texts = textsOf([
    ["services/app/package.json", manifest],
    ["services/app/src/bin/app.ts", "export {};\n"],
    ["services/app/src/debt.ts", "export {};\n"],
  ]);
  const { findings } = reachableFindings(baseline, texts, [workspace]);
  assert.equal(findings.length, 1);
  assert.match(findings[0] ?? "", /fixed\.ts is reachable or gone/u);
});

void test("pruning removes the resolved entry and keeps the other debt", () => {
  assert.deepEqual(prunedBaseline(baseline, ratchetTexts(), [workspace]), {
    schemaVersion: 1,
    unreachable: Object.fromEntries([["services/app/src/debt.ts", "old debt"]]),
  });
});

void test("a new unreachable file fails and pruning never records it", () => {
  const texts = ratchetTexts([["services/app/src/new.ts", "export {};\n"]]);
  const { findings } = reachableFindings(baseline, texts, [workspace]);
  assert.ok(
    findings.some((line) => line.startsWith("services/app/src/new.ts")),
  );
  assert.throws(
    () => prunedBaseline(baseline, texts, [workspace]),
    /new unreachable files:\nservices\/app\/src\/new\.ts/u,
  );
});
