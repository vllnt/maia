import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ESLint } from "eslint";

import { baselinePath } from "../../source-organization/index.mjs";
import { effectBoundariesPolicy, effectLink } from "../policy/index.mjs";

import {
  effectBoundaries,
  effectBoundariesRuleset,
  effectRules,
  makeEffectBoundaries,
  pluginName,
} from "./plugin.mjs";

const file = "packages/example/src/orders/reader.ts";
const text = `export const load = async () => JSON.parse(await read());
export const now = Date.now();
`;
const links = Object.keys(effectBoundariesPolicy.anchors).map((anchor) =>
  effectLink(
    /** @type {import("../policy/policy.mjs").EffectAnchor} */ (anchor),
  ),
);

/**
 * @template T
 * @param {(root: string) => Promise<T>} callback
 */
const withRoot = async (callback) => {
  const root = mkdtempSync(join(tmpdir(), "maia-effect-boundaries-"));
  try {
    return await callback(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} root @param {unknown} section */
const writeLedger = (root, section) => {
  mkdirSync(join(root, "scripts/quality/lint-policy"), { recursive: true });
  const path = join(root, baselinePath);
  writeFileSync(path, JSON.stringify({ effectBoundaries: section }));
  return path;
};

/** @param {string} root @param {string} [baselineFile] */
const lint = async (root, baselineFile) => {
  const eslint = new ESLint({
    cwd: root,
    overrideConfig: [makeEffectBoundaries({ baselineFile, root })],
    overrideConfigFile: true,
  });
  const [result] = await eslint.lintText(text, { filePath: join(root, file) });
  if (!result || result.messages.some(({ fatal }) => fatal === true))
    throw new Error("The fixture failed to parse.");
  return result.messages.map(
    ({ line, ruleId }) => `${ruleId ?? ""}@${String(line)}`,
  );
};

void test("the config is additive: every rule at error, no ignores or overrides", () => {
  assert.deepEqual(Object.keys(effectBoundaries).toSorted(), [
    "files",
    "plugins",
    "rules",
    "settings",
  ]);
  assert.deepEqual(
    effectBoundaries.rules,
    Object.fromEntries(
      effectRules.map((rule) => [`${pluginName}/${rule.name}`, "error"]),
    ),
  );
  assert.equal(effectBoundariesRuleset.ledger.section, "effectBoundaries");
});

void test("every message says what to use instead and links an anchor of docs/contributing/effect.mdx", () => {
  effectRules.forEach((rule) => {
    assert.ok(rule.description.length > 0, rule.name);
    Object.entries(rule.messages).forEach(([messageId, message]) => {
      assert.ok(
        links.some((link) => message.endsWith(`(${link}).`)),
        `${rule.name}/${messageId}: ${message}`,
      );
      assert.match(
        message,
        /\b(?:Use|Replace|Write|Read|Decode|Draw|Create|Declare|Move|Spawn|Call|Keep|Do not)\b/u,
      );
    });
  });
});

void test("ESLint reports every gap, and the ledger suppresses only the recorded counts", () =>
  withRoot(async (root) => {
    const expected = [
      `${pluginName}/promise-orchestration@1`,
      `${pluginName}/promise-orchestration@1`,
      `${pluginName}/ambient-reads@1`,
      `${pluginName}/ambient-reads@2`,
    ];
    const unrecorded = await lint(root);
    assert.deepEqual(unrecorded.toSorted(), expected.toSorted());
    const ledger = writeLedger(root, {
      [`${pluginName}/ambient-reads`]: { [file]: 2 },
      [`${pluginName}/promise-orchestration`]: { [file]: 1 },
    });
    assert.deepEqual(await lint(root, ledger), [
      `${pluginName}/promise-orchestration@1`,
      `${pluginName}/promise-orchestration@1`,
    ]);
    writeLedger(root, {
      [`${pluginName}/ambient-reads`]: { [file]: 2 },
      [`${pluginName}/promise-orchestration`]: { [file]: 2 },
    });
    assert.deepEqual(await lint(root, ledger), []);
  }));

void test("a missing section or an unknown rule fails lint closed", () =>
  withRoot(async (root) => {
    mkdirSync(join(root, "scripts/quality/lint-policy"), { recursive: true });
    const path = join(root, baselinePath);
    writeFileSync(path, JSON.stringify({ sourceOrganization: {} }));
    await assert.rejects(lint(root, path), /effectBoundaries object/u);
    writeLedger(root, { [`${pluginName}/unknown`]: {} });
    await assert.rejects(lint(root, path), /unknown rule/u);
  }));
