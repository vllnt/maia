import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { parse } from "yaml";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const expectedCanarySteps = Object.freeze([
  "Check out source",
  "Install pnpm",
  "Install Node.js",
  "Install dependencies",
  "Derive unique canary version",
  "Build public package closure",
  "Prepare exact canary manifests",
  "Pack exact canary tarballs",
  "Upload exact canary tarballs",
]);

/** @param {unknown} value @returns {Record<string, unknown>} */
const requireRecord = (value) => {
  assert.equal(typeof value, "object");
  assert.ok(value && !Array.isArray(value));
  return /** @type {Record<string, unknown>} */ (value);
};

/** @param {string} relativePath */
const readJson = (relativePath) =>
  requireRecord(
    /** @type {unknown} */ (
      JSON.parse(readFileSync(`${repositoryRoot}/${relativePath}`, "utf8"))
    ),
  );

/** @param {string} relativePath */
const readWorkflow = (relativePath) =>
  requireRecord(
    /** @type {unknown} */ (
      parse(readFileSync(`${repositoryRoot}/${relativePath}`, "utf8"))
    ),
  );

/** @param {Record<string, unknown>} workflow @param {string} name */
const workflowJob = (workflow, name) =>
  requireRecord(requireRecord(workflow.jobs)[name]);

/** @param {Record<string, unknown>} job */
const workflowSteps = (job) => {
  assert.ok(Array.isArray(job.steps));
  return job.steps.map(requireRecord);
};

/** @param {Record<string, unknown>} job @param {string} name */
const workflowStep = (job, name) => {
  const step = workflowSteps(job).find((candidate) => candidate.name === name);
  assert.ok(step);
  return step;
};

/** @param {Record<string, unknown>} publish */
const publishCommand = (publish) => {
  const step = workflowStep(
    publish,
    "Publish and verify private-source OIDC canary",
  );
  assert.equal(typeof step.run, "string");
  return /** @type {string} */ (step.run);
};

/** @param {Record<string, unknown>} publish */
const installCommand = (publish) => {
  const step = workflowStep(publish, "Install exact published canary closure");
  assert.equal(typeof step.run, "string");
  return /** @type {string} */ (step.run);
};

/** @param {string} command */
const assertInstalledLifecycleCommand = (command) => {
  assert.match(command, /unset NODE_AUTH_TOKEN NPM_TOKEN/u);
  assert.match(command, /NPM_CONFIG_USERCONFIG/u);
  assert.match(command, /--ignore-scripts/u);
  assert.match(command, /"@maiaos\/cli@\$CANARY_VERSION"/u);
  assert.match(command, /"@maiaos\/node@\$CANARY_VERSION"/u);
  assert.match(command, /\.\/node_modules\/\.bin\/maia --version/u);
  assert.match(command, /\.\/node_modules\/\.bin\/maia-node --version/u);
  assert.match(
    command,
    /\[\s*"cli",\s*"local-ipc",\s*"node",\s*"protocol",\s*"sdk",\s*"telemetry",?\s*\]/u,
  );
  assert.match(command, /XDG_RUNTIME_DIR/u);
  assert.match(command, /installed-canary-lifecycle\.mjs/u);
  assert.match(command, /--root "\$INSTALL_ROOT\/project"/u);
  assert.doesNotMatch(
    command,
    /npm publish|--provenance|MAIA_(?:CLI|NODE)_TEST/u,
  );
};

void test("keeps private-repository OIDC canaries tokenless and provenance-free", () => {
  const publish = workflowJob(
    readWorkflow(".github/workflows/publish.yml"),
    "publish",
  );
  assert.equal(publish["timeout-minutes"], 45);
  assert.equal(
    typeof workflowStep(publish, "Reverify downloaded canary tarballs").run,
    "string",
  );
  assert.deepEqual(
    publish.permissions,
    Object.fromEntries([
      ["contents", "read"],
      ["id-token", "write"],
    ]),
  );
  const command = publishCommand(publish);
  assert.match(command, /Ambient npm authentication is forbidden/u);
  assert.match(command, /NPM_CONFIG_USERCONFIG/u);
  assert.match(command, /NPM_CONFIG_GLOBALCONFIG/u);
  assert.match(command, /NPM_CONFIG_REGISTRY/u);
  assert.match(command, /cd "\$RUNNER_TEMP"/u);
  assert.match(command, /unset NODE_AUTH_TOKEN NPM_TOKEN/u);
  assert.match(command, /--provenance=false/u);
  assert.match(command, /--registry=https:\/\/registry\.npmjs\.org\//u);
  assert.doesNotMatch(command, /--provenance(?:\s|\\)/u);
});

void test("verifies each exact package and tags before publishing the next", () => {
  const publish = workflowJob(
    readWorkflow(".github/workflows/publish.yml"),
    "publish",
  );
  const command = publishCommand(publish);
  assert.match(command, /dist\.integrity/u);
  assert.match(command, /dist\.integrity[^\n]+\|\| true/u);
  assert.match(command, /dist-tags\.canary/u);
  assert.match(command, /dist-tags\.latest/u);
  assert.equal(command.match(/for PACKAGE in/g)?.length, 1);
  assert.ok(
    command.indexOf("npm publish") < command.indexOf("REGISTRY_OUTPUT"),
  );
});

void test("installs the exact published canary closure without credentials or scripts", () => {
  const publish = workflowJob(
    readWorkflow(".github/workflows/publish.yml"),
    "publish",
  );
  const steps = workflowSteps(publish);
  const publishIndex = steps.findIndex(
    (step) => step.name === "Publish and verify private-source OIDC canary",
  );
  const installIndex = steps.findIndex(
    (step) => step.name === "Install exact published canary closure",
  );
  assert.ok(publishIndex >= 0 && installIndex > publishIndex);

  assertInstalledLifecycleCommand(installCommand(publish));
});

void test("admits only a successful trusted main CI push", () => {
  const workflow = readWorkflow(".github/workflows/publish.yml");
  assert.deepEqual(Object.keys(requireRecord(workflow.jobs)), [
    "canary",
    "publish",
  ]);
  assert.deepEqual(requireRecord(requireRecord(workflow.on).workflow_run), {
    branches: ["main"],
    types: ["completed"],
    workflows: ["CI"],
  });
  const canary = workflowJob(workflow, "canary");
  assert.equal(canary["runs-on"], "macos-15");
  assert.equal(typeof canary.if, "string");
  const gate = /** @type {string} */ (canary.if);
  assert.match(gate, /workflow_run\.conclusion == 'success'/u);
  assert.match(gate, /workflow_run\.event == 'push'/u);
  assert.match(gate, /workflow_run\.head_branch == 'main'/u);
  assert.match(gate, /head_repository\.full_name == github\.repository/u);
  assert.equal(requireRecord(workflow.concurrency).group, "publish-main");
});

void test("builds the canary without repeating the CI check or a broad cache", () => {
  const workflow = readWorkflow(".github/workflows/publish.yml");
  const canary = workflowJob(workflow, "canary");
  assert.deepEqual(
    workflowSteps(canary).map((step) => step.name),
    expectedCanarySteps,
  );
  assert.doesNotMatch(
    readFileSync(`${repositoryRoot}/.github/workflows/publish.yml`, "utf8"),
    /actions\/cache|pnpm check/u,
  );
});

void test("splits local check into a quality graph and package tests", () => {
  const manifest = readJson("package.json");
  const scripts = requireRecord(manifest.scripts);
  assert.equal(typeof scripts.check, "string");
  const check = /** @type {string} */ (scripts.check);
  assert.match(check, /pnpm check:quality && pnpm test/u);
  assert.match(
    /** @type {string} */ (scripts["check:quality"]),
    /turbo run lint typecheck build --concurrency=8/u,
  );
  assert.doesNotMatch(check, /pnpm lint && pnpm typecheck/u);
});
