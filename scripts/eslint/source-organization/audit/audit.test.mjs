import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { ESLint } from "eslint";

import {
  baselinePath,
  baselineSection,
  serializeBaseline,
} from "../baseline/index.mjs";
import { makeSourceOrganization } from "../plugin/index.mjs";
import { put, putAll, withFixture } from "../testing/fixture.mjs";

import {
  checkSourceOrganizationBaseline,
  pruneSourceOrganizationBaseline,
  scanSourceOrganization,
} from "./audit.mjs";

const scope = "packages/example/src/orders";
const files = [
  `${scope}/index.ts`,
  `${scope}/orders-reader.ts`,
  `${scope}/orders-writer.ts`,
  `${scope}/reader.test.ts`,
];

/** @param {string} root @param {ReadonlyArray<string>} [extra] */
const prepare = (root, extra = []) => {
  putAll(root, [...files, ...extra]);
  put(
    root,
    `${scope}/index.ts`,
    'export { value } from "./orders-reader.js";\n',
  );
};

/** @param {string} root @param {unknown} section */
const writeBaseline = (root, section) => {
  mkdirSync(join(root, "scripts/quality/lint-policy"), { recursive: true });
  writeFileSync(
    join(root, baselinePath),
    `${JSON.stringify({ [baselineSection]: section, findings: ["kept.ts: lint-policy finding"] }, undefined, 2)}\n`,
  );
};

const recorded = {
  ["maia-source/no-stutter"]: {
    [`${scope}/orders-reader.ts`]: 1,
    [`${scope}/orders-writer.ts`]: 1,
  },
  ["maia-source/test-pairing"]: { [`${scope}/reader.test.ts`]: 1 },
};

void test("the scan runs every rule once per key, as ESLint would without a baseline", () =>
  withFixture((root) => {
    prepare(root);
    const { occurrences, unreadable } = scanSourceOrganization({
      paths: [...files, "README.md", "packages/example/scripts/build.mjs"],
      root,
    });
    assert.deepEqual(unreadable, []);
    assert.deepEqual(
      Object.fromEntries(
        [...occurrences].map(([rule, entries]) => [
          rule,
          Object.fromEntries(entries),
        ]),
      ),
      recorded,
    );
  }));

void test("the gate passes on an exact baseline and fails on new or resolved violations", () =>
  withFixture((root) => {
    prepare(root);
    writeBaseline(root, recorded);
    const exact = checkSourceOrganizationBaseline({ paths: files, root });
    assert.deepEqual(exact.findings, []);
    assert.match(exact.summary[0] ?? "", /3 entries, 3 occurrences/u);
    putAll(root, [`${scope}/orders-audit.ts`]);
    assert.match(
      checkSourceOrganizationBaseline({
        paths: [...files, `${scope}/orders-audit.ts`],
        root,
      }).findings.join("\n"),
      /orders-audit\.ts: new maia-source\/no-stutter violation/u,
    );
    assert.match(
      checkSourceOrganizationBaseline({
        paths: files.slice(0, 2),
        root,
      }).findings.join("\n"),
      /remove the resolved maia-source\/no-stutter entry for .+orders-writer\.ts/u,
    );
  }));

void test("pruning drops resolved entries, keeps other findings and never records new ones", () =>
  withFixture((root) => {
    prepare(root, [`${scope}/orders-audit.ts`]);
    writeBaseline(root, recorded);
    pruneSourceOrganizationBaseline({
      paths: [...files.slice(0, 2), `${scope}/orders-audit.ts`],
      root,
    });
    const document = JSON.parse(readFileSync(join(root, baselinePath), "utf8"));
    assert.deepEqual(document, {
      [baselineSection]: {
        ["maia-source/no-stutter"]: { [`${scope}/orders-reader.ts`]: 1 },
      },
      findings: ["kept.ts: lint-policy finding"],
    });
  }));

void test("pruning refuses to write while a directory is unreadable", () =>
  withFixture((root) => {
    prepare(root);
    writeBaseline(root, recorded);
    const before = readFileSync(join(root, baselinePath), "utf8");
    assert.throws(
      () =>
        pruneSourceOrganizationBaseline({
          fileSystem: {
            readDirectory: () => {
              throw new Error("EACCES");
            },
            stat: () => "directory",
          },
          paths: files,
          root,
        }),
      /Refusing to prune/u,
    );
    assert.equal(readFileSync(join(root, baselinePath), "utf8"), before);
  }));

const parityFiles = [
  ...files,
  "packages/example/src/ledger/index.ts",
  "packages/example/src/ledger/entry.ts",
  "packages/example/src/ledger/entry.test.ts",
];

/** @param {string} root @param {string} baselineFile */
const lintedRules = async (root, baselineFile) => {
  const eslint = new ESLint({
    cwd: root,
    overrideConfig: [makeSourceOrganization({ baselineFile, root })],
    overrideConfigFile: true,
  });
  const results = await eslint.lintFiles(
    parityFiles.map((file) => join(root, file)),
  );
  return results.flatMap(({ messages }) =>
    messages.map(({ ruleId }) => ruleId),
  );
};

void test("a baseline written from the scan silences ESLint exactly", () =>
  withFixture(async (root) => {
    prepare(root, parityFiles);
    put(
      root,
      `${scope}/orders-reader.ts`,
      'export { a } from "../ledger/entry.js";\nexport { b } from "../ledger/entry.js";\n',
    );
    const { occurrences } = scanSourceOrganization({
      paths: parityFiles,
      root,
    });
    const section = serializeBaseline(occurrences);
    writeBaseline(root, section);
    const file = join(root, baselinePath);
    assert.deepEqual(await lintedRules(root, file), []);
    writeBaseline(root, {
      ...section,
      ["maia-source/scope-entry-imports"]: { [`${scope}/orders-reader.ts`]: 1 },
    });
    assert.deepEqual(await lintedRules(root, file), [
      "maia-source/scope-entry-imports",
      "maia-source/scope-entry-imports",
    ]);
  }));

void test("the repository matches its shrink-only source-organization baseline", () => {
  const { findings } = checkSourceOrganizationBaseline();
  assert.deepEqual(findings, []);
});
