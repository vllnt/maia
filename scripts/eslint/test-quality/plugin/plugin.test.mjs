import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ESLint } from "eslint";

import { baselinePath } from "../../source-organization/index.mjs";
import { testLink, testQualityPolicy } from "../policy/index.mjs";

import {
  makeTestQuality,
  pluginName,
  testQuality,
  testQualityRuleset,
  testRules,
} from "./plugin.mjs";

const file = "packages/example/src/orders/reader.test.ts";
const text = `vi.mock("./reader.js");
await new Promise((resolve) => setTimeout(resolve, 10));
`;

void test("the config is additive: every rule at error", () => {
  assert.deepEqual(
    testQuality.rules,
    Object.fromEntries(
      testRules.map((rule) => [`${pluginName}/${rule.name}`, "error"]),
    ),
  );
  assert.equal(testQualityRuleset.ledger.section, "testQuality");
});

void test("every message says what to do and links an anchor of docs/contributing/testing.mdx", () => {
  const links = Object.keys(testQualityPolicy.anchors).map((anchor) =>
    testLink(/** @type {import("../policy/policy.mjs").TestAnchor} */ (anchor)),
  );
  testRules.forEach((rule) => {
    Object.entries(rule.messages).forEach(([messageId, message]) => {
      assert.ok(
        links.some((link) => message.endsWith(`(${link}).`)),
        `${rule.name}/${messageId}`,
      );
    });
  });
});

/** @param {string} root @param {string} [baselineFile] */
const lint = async (root, baselineFile) => {
  const eslint = new ESLint({
    cwd: root,
    overrideConfig: [makeTestQuality({ baselineFile, root })],
    overrideConfigFile: true,
  });
  const [result] = await eslint.lintText(text, { filePath: join(root, file) });
  return (result?.messages ?? []).map(({ ruleId }) => ruleId);
};

void test("ESLint reports test gaps, and the ledger suppresses only the recorded counts", async () => {
  const root = mkdtempSync(join(tmpdir(), "maia-test-quality-"));
  try {
    assert.deepEqual(await lint(root), [
      `${pluginName}/owned-module-mock`,
      `${pluginName}/test-sleep`,
    ]);
    mkdirSync(join(root, "scripts/quality/lint-policy"), { recursive: true });
    const ledger = join(root, baselinePath);
    writeFileSync(
      ledger,
      JSON.stringify({
        testQuality: { [`${pluginName}/test-sleep`]: { [file]: 1 } },
      }),
    );
    assert.deepEqual(await lint(root, ledger), [
      `${pluginName}/owned-module-mock`,
    ]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
