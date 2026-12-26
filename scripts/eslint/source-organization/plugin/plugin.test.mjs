import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { ESLint } from "eslint";

import { baselinePath, baselineSection } from "../baseline/index.mjs";
import { policyLink, sourceOrganizationPolicy } from "../policy/index.mjs";
import { put, putAll, withFixture } from "../testing/fixture.mjs";

import {
  makeSourceOrganization,
  pluginName,
  repositoryRoot,
  ruleId,
  sourceOrganization,
  sourceRules,
} from "./plugin.mjs";

const scope = "packages/example/src/orders";
const links = Object.keys(sourceOrganizationPolicy.anchors).map((anchor) =>
  policyLink(
    /** @type {import("../policy/policy.mjs").PolicyAnchor} */ (anchor),
  ),
);

/** @param {string} root @param {string} [baselineFile] @param {string} [cwd] */
const lint = (root, baselineFile, cwd = root) =>
  new ESLint({
    cwd,
    overrideConfig: [makeSourceOrganization({ baselineFile, root })],
    overrideConfigFile: true,
  });

/** @param {ESLint} eslint @param {string} path @param {string} [text] */
const ruleMessages = async (eslint, path, text) => {
  const [result] =
    text === undefined
      ? await eslint.lintFiles([path])
      : await eslint.lintText(text, { filePath: path });
  if (
    !result ||
    result.messages.some(({ fatal, ruleId: id }) => fatal === true || !id)
  )
    throw new Error(`${path} was ignored or failed to parse.`);
  return result.messages.map(({ ruleId: id }) => id ?? "");
};

/** @param {string} root @param {Readonly<Record<string, Readonly<Record<string, number>>>>} entries */
const writeBaseline = (root, entries) => {
  const file = join(root, baselinePath);
  mkdirSync(join(root, "scripts/quality/lint-policy"), { recursive: true });
  writeFileSync(file, JSON.stringify({ [baselineSection]: entries }));
  return file;
};

/** A stuttering file with two private imports from another scope. @param {string} root */
const prepareViolations = (root) => {
  putAll(root, [
    `${scope}/index.ts`,
    `${scope}/orders.test.js`,
    "packages/example/src/ledger/entry.js",
  ]);
  return put(
    root,
    `${scope}/orders-reader.js`,
    'export { a } from "../ledger/entry.js";\nexport { b } from "../ledger/entry.js";\n',
  );
};

void test("the config is additive: every rule at error, no ignores or overrides", () => {
  assert.deepEqual(Object.keys(sourceOrganization).toSorted(), [
    "files",
    "plugins",
    "rules",
    "settings",
  ]);
  assert.deepEqual(Object.keys(sourceOrganization.settings ?? {}), [
    pluginName,
  ]);
  assert.deepEqual(Object.keys(sourceOrganization.plugins ?? {}), [pluginName]);
  assert.deepEqual(
    sourceOrganization.rules,
    Object.fromEntries(sourceRules.map((rule) => [ruleId(rule), "error"])),
  );
  assert.equal(repositoryRoot.endsWith("/scripts"), false);
});

void test("every message says what to do and links an anchor of the policy document", () => {
  sourceRules.forEach((rule) => {
    assert.ok(rule.description.length > 0, rule.name);
    Object.entries(rule.messages).forEach(([messageId, message]) => {
      assert.ok(
        links.some((link) => message.endsWith(`(${link}).`)),
        `${rule.name}/${messageId}: ${message}`,
      );
    });
  });
});

void test("ESLint reports violations and the baseline suppresses only recorded counts", () =>
  withFixture(async (root) => {
    const file = prepareViolations(root);
    assert.deepEqual(await ruleMessages(lint(root), file), [
      `${pluginName}/no-stutter`,
      `${pluginName}/scope-entry-imports`,
      `${pluginName}/scope-entry-imports`,
    ]);
    const recorded = writeBaseline(root, {
      [`${pluginName}/no-stutter`]: { [`${scope}/orders-reader.js`]: 1 },
      [`${pluginName}/scope-entry-imports`]: {
        [`${scope}/orders-reader.js`]: 1,
      },
    });
    assert.deepEqual(await ruleMessages(lint(root, recorded), file), [
      `${pluginName}/scope-entry-imports`,
      `${pluginName}/scope-entry-imports`,
    ]);
    writeBaseline(root, {
      [`${pluginName}/no-stutter`]: { [`${scope}/orders-reader.js`]: 1 },
      [`${pluginName}/scope-entry-imports`]: {
        [`${scope}/orders-reader.js`]: 2,
      },
    });
    assert.deepEqual(await ruleMessages(lint(root, recorded), file), []);
  }));

void test("files outside the configured repository never use its baseline", () =>
  withFixture((root) =>
    withFixture(async (other) => {
      const recorded = writeBaseline(root, {
        [`${pluginName}/no-stutter`]: { [`${scope}/orders-reader.js`]: 1 },
        [`${pluginName}/scope-entry-imports`]: {
          [`${scope}/orders-reader.js`]: 2,
        },
      });
      const file = prepareViolations(other);
      const messages = await ruleMessages(lint(root, recorded, other), file);
      assert.equal(messages.length, 3);
    }),
  ));

void test("a missing or malformed baseline fails lint closed", () =>
  withFixture(async (root) => {
    const file = prepareViolations(root);
    const clean = join(root, `${scope}/orders.test.js`);
    const missing = join(root, baselinePath);
    await assert.rejects(ruleMessages(lint(root, missing), file), /ENOENT/u);
    await assert.rejects(ruleMessages(lint(root, missing), clean), /ENOENT/u);
    writeBaseline(root, { [`${pluginName}/unknown`]: {} });
    await assert.rejects(
      ruleMessages(lint(root, missing), file),
      /unknown rule/u,
    );
  }));

/** @param {string} root @param {string} baselineFile @param {string} file */
const cachedRules = async (root, baselineFile, file) => {
  const eslint = new ESLint({
    cache: true,
    cacheLocation: join(root, ".eslintcache"),
    cacheStrategy: "content",
    cwd: root,
    overrideConfig: [makeSourceOrganization({ baselineFile, root })],
    overrideConfigFile: true,
  });
  const [result] = await eslint.lintFiles([file]);
  return (result?.messages ?? []).map(({ ruleId: id }) => id ?? "");
};

void test("a baseline change invalidates ESLint's content cache", () =>
  withFixture(async (root) => {
    const file = prepareViolations(root);
    const recorded = writeBaseline(root, {
      [`${pluginName}/no-stutter`]: { [`${scope}/orders-reader.js`]: 1 },
      [`${pluginName}/scope-entry-imports`]: {
        [`${scope}/orders-reader.js`]: 2,
      },
    });
    assert.deepEqual(await cachedRules(root, recorded, file), []);
    writeBaseline(root, {
      [`${pluginName}/scope-entry-imports`]: {
        [`${scope}/orders-reader.js`]: 2,
      },
    });
    assert.deepEqual(await cachedRules(root, recorded, file), [
      `${pluginName}/no-stutter`,
    ]);
  }));

void test("a single staged text is checked against its on-disk siblings", () =>
  withFixture(async (root) => {
    putAll(root, [
      `${scope}/index.ts`,
      `${scope}/reader.js`,
      `${scope}/reader.test.js`,
    ]);
    const staged = join(root, `${scope}/reader-failures.test.js`);
    assert.deepEqual(
      await ruleMessages(lint(root), staged, "export const value = 1;\n"),
      [`${pluginName}/test-pairing`],
    );
    assert.deepEqual(
      await ruleMessages(lint(root), join(root, `${scope}/orders-x.js`), ""),
      [`${pluginName}/no-stutter`],
    );
  }));
