import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";

const telemetryDisabled = "TURBO_TELEMETRY_DISABLED";

/** @typedef {{ tasks: Array<{ taskId: string; hash: string; inputs: Record<string, string> }> }} TurboDryRun */

/** @param {string} root @param {string} path @param {string} text */
const put = (root, path, text) => {
  const absolute = join(root, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, text);
};

/** @type {ReadonlyArray<readonly [string, string]>} */
const workspaceFiles = [
  [
    "package.json",
    JSON.stringify({
      name: "cache-probe",
      packageManager: "pnpm@11.20.0",
      private: true,
    }),
  ],
  ["pnpm-workspace.yaml", "packages:\n  - packages/*\n  - services/*\n"],
  [
    "packages/sdk/package.json",
    JSON.stringify({
      name: "@maiaos/sdk",
      scripts: { lint: "true" },
      version: "0.0.0",
    }),
  ],
  ["packages/sdk/src/index.ts", "export const version = 1;\n"],
  [
    "services/node/package.json",
    JSON.stringify({
      name: "@maiaos/node",
      scripts: { build: "true", lint: "true" },
      version: "0.0.0",
    }),
  ],
  ["services/node/src/index.ts", "export const version = 1;\n"],
];

/** @param {string} root */
const prepareWorkspace = (root) => {
  workspaceFiles.forEach(([path, text]) => {
    put(root, path, text);
  });
  put(
    root,
    "turbo.json",
    readFileSync(join(repositoryRoot, "turbo.json"), "utf8"),
  );
};

/** The Effect-boundary and test-quality rules are lint inputs too. */
const rulesetPolicies = [
  "scripts/eslint/effect-boundaries/policy/policy.mjs",
  "scripts/eslint/test-quality/policy/policy.mjs",
];

/** @param {string} root @param {Readonly<{ baseline: boolean; config: boolean; rule: boolean }>} changed */
const setRootInputs = (root, changed) => {
  put(
    root,
    "eslint.config.mjs",
    changed.config
      ? "export default [{ name: 'changed' }];\n"
      : "export default [];\n",
  );
  put(
    root,
    "scripts/eslint/source-organization/layout/layout.mjs",
    `export const rule = ${changed.rule ? "2" : "1"};\n`,
  );
  rulesetPolicies.forEach((path) => {
    put(root, path, "export const policy = {};\n");
  });
  put(
    root,
    "scripts/quality/lint-policy/lint-policy-baseline.json",
    `{ "sourceOrganization": { "count": ${changed.baseline ? "2" : "1"} } }\n`,
  );
};

/** @param {string} root @param {string} packageName */
const lintTask = (root, packageName) => {
  const result = spawnSync(
    join(repositoryRoot, "node_modules/.bin/turbo"),
    ["run", "lint", `--filter=${packageName}`, "--dry=json"],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, [telemetryDisabled]: "1" },
      timeout: 20_000,
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const parsed = /** @type {TurboDryRun} */ (JSON.parse(result.stdout));
  const task = parsed.tasks.find(
    (entry) => entry.taskId === `${packageName}#lint`,
  );
  assert.ok(task, `missing ${packageName} lint dry-run task`);
  return { hash: task.hash, inputs: Object.keys(task.inputs) };
};

/** @param {string} root @param {string} packageName */
const checkCacheInvalidation = (root, packageName) => {
  setRootInputs(root, { baseline: false, config: false, rule: false });
  const before = lintTask(root, packageName);
  assert.deepEqual(lintTask(root, packageName), before);
  assert.ok(before.inputs.includes("../../eslint.config.mjs"));
  assert.ok(
    before.inputs.includes(
      "../../scripts/eslint/source-organization/layout/layout.mjs",
    ),
  );
  rulesetPolicies.forEach((path) => {
    assert.ok(before.inputs.includes(`../../${path}`), path);
  });
  setRootInputs(root, { baseline: false, config: true, rule: false });
  const configChanged = lintTask(root, packageName);
  assert.notEqual(configChanged.hash, before.hash);
  setRootInputs(root, { baseline: false, config: true, rule: true });
  const ruleChanged = lintTask(root, packageName);
  assert.notEqual(ruleChanged.hash, configChanged.hash);
  setRootInputs(root, { baseline: true, config: true, rule: true });
  assert.notEqual(lintTask(root, packageName).hash, ruleChanged.hash);
};

void test("SDK and Node lint cache keys change with root ESLint config, repository rules and the baseline", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-lint-cache-"));
  try {
    prepareWorkspace(root);
    ["@maiaos/sdk", "@maiaos/node"].forEach((packageName) => {
      checkCacheInvalidation(root, packageName);
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
