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
    /\[\s*"agent",\s*"cli",\s*"node",\s*"protocol",\s*"sdk",?\s*\]/u,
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
  assert.equal(publish["runs-on"], "ubuntu-latest");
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
  assert.match(command, /__maia_missing_latest__/u);
  assert.match(command, /LATEST_AFTER/u);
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

void test("runs only for numbered 0.1.0 canary tags and the blocked stable tag", () => {
  const workflow = readWorkflow(".github/workflows/publish.yml");
  const source = readFileSync(
    `${repositoryRoot}/.github/workflows/publish.yml`,
    "utf8",
  );
  assert.deepEqual(requireRecord(workflow.on), {
    push: { tags: ["v0.1.0", "v0.1.0-canary.*"] },
  });
  assert.doesNotMatch(source, /workflow_run|branches:\s*\n\s*- main/u);
  assert.deepEqual(Object.keys(requireRecord(workflow.jobs)), [
    "preflight",
    "canary",
    "publish",
  ]);
  const concurrency = requireRecord(workflow.concurrency);
  assert.equal(concurrency["cancel-in-progress"], false);
  assert.equal(concurrency.group, "publish-${{ github.ref }}");
});

void test("uses a cheap least-privilege preflight before macOS or OIDC", () => {
  const workflow = readWorkflow(".github/workflows/publish.yml");
  const preflight = workflowJob(workflow, "preflight");
  assert.equal(preflight["runs-on"], "linux-2vcpu");
  assert.equal(preflight["timeout-minutes"], 3);
  assert.deepEqual(preflight.permissions, {
    actions: "read",
    contents: "read",
  });
  const checkout = requireRecord(
    workflowStep(preflight, "Check out exact tagged SHA").with,
  );
  assert.equal(checkout.ref, "${{ github.sha }}");
  assert.equal(checkout["persist-credentials"], false);
  assert.doesNotMatch(JSON.stringify(preflight), /id-token|NPM_TOKEN/u);
});

void test("fetches exact refs and verifies trusted main CI in preflight", () => {
  const workflow = readWorkflow(".github/workflows/publish.yml");
  const preflight = workflowJob(workflow, "preflight");
  const fetch = /** @type {string} */ (
    workflowStep(preflight, "Fetch exact canary refs").run
  );
  assert.match(fetch, /refs\/heads\/main:refs\/remotes\/origin\/main/u);
  assert.match(fetch, /\+\$RELEASE_REF:\$RELEASE_REF/u);
  const verify = workflowStep(
    preflight,
    "Verify trusted main CI and releasable closure",
  );
  assert.equal(
    verify.run,
    "node scripts/release/tagged-release-preflight.mjs verify",
  );
  assert.deepEqual(
    verify.env,
    Object.fromEntries([["GITHUB_TOKEN", "${{ github.token }}"]]),
  );
});

void test("blocks stable and gates canary build on preflight plus the kill switch", () => {
  const workflow = readWorkflow(".github/workflows/publish.yml");
  const preflight = workflowJob(workflow, "preflight");
  const stable = workflowStep(preflight, "Report blocked stable channel");
  assert.match(/** @type {string} */ (stable.if), /stable-blocked/u);
  assert.match(/** @type {string} */ (stable.run), /intentionally blocked/u);

  const canary = workflowJob(workflow, "canary");
  assert.equal(canary.needs, "preflight");
  assert.match(/** @type {string} */ (canary.if), /CANARY_ENABLED/u);
  assert.match(
    /** @type {string} */ (canary.if),
    /needs\.preflight\.outputs\.publish == 'true'/u,
  );
  assert.equal(canary["runs-on"], "macos-15");
  assert.deepEqual(
    workflowSteps(canary).map((step) => step.name),
    expectedCanarySteps,
  );
});

void test("checks out the exact tag SHA throughout and uses its exact npm version", () => {
  const workflow = readWorkflow(".github/workflows/publish.yml");
  [
    [workflowJob(workflow, "preflight"), "Check out exact tagged SHA"],
    [workflowJob(workflow, "canary"), "Check out source"],
    [workflowJob(workflow, "publish"), "Check out verification source"],
  ].forEach(([job, name]) => {
    const configuration = requireRecord(
      workflowStep(
        /** @type {Record<string, unknown>} */ (job),
        /** @type {string} */ (name),
      ).with,
    );
    assert.equal(configuration.ref, "${{ github.sha }}");
    assert.equal(configuration["persist-credentials"], false);
  });
  const source = readFileSync(
    `${repositoryRoot}/.github/workflows/publish.yml`,
    "utf8",
  );
  assert.match(source, /0\\\.1\\\.0-canary\\\.\[1-9\]\[0-9\]\*/u);
  assert.match(source, /refs\/tags\/v\$CANARY_VERSION/u);
  assert.doesNotMatch(source, /EXPECTED_VERSION|GITHUB_RUN_NUMBER/u);
});

void test("fails on the retired release closure before any build or publish", () => {
  const source = readFileSync(
    `${repositoryRoot}/.github/workflows/publish.yml`,
    "utf8",
  );
  const preflightVerify = source.indexOf("tagged-release-preflight.mjs verify");
  const build = source.indexOf("Build public package closure");
  const publish = source.indexOf('npm publish "$TARBALL"');
  assert.ok(preflightVerify >= 0 && preflightVerify < build && build < publish);
  assert.match(source, /needs: preflight/u);
  assert.match(
    readFileSync(
      `${repositoryRoot}/scripts/release/tagged-release-preflight.mjs`,
      "utf8",
    ),
    /RETIRED_NPM_PACKAGES[\s\S]*@maiaos\/local-ipc/u,
  );
});

void test("builds the explicit five-package canary without widening stable", () => {
  const workflow = readWorkflow(".github/workflows/publish.yml");
  const canary = workflowJob(workflow, "canary");
  assert.deepEqual(
    workflowSteps(canary).map((step) => step.name),
    expectedCanarySteps,
  );
  const source = readFileSync(
    `${repositoryRoot}/.github/workflows/publish.yml`,
    "utf8",
  );
  assert.match(source, /canary-packages\.mjs prepare --mode=canary/u);
  assert.equal(source.match(/--mode=canary/g)?.length, 3);
  assert.match(
    source,
    /packages\/sdk \\\n\s+packages\/agent \\\n\s+services\/node/u,
  );
  assert.match(
    source,
    /packages\/protocol \\\n\s+packages\/sdk \\\n\s+packages\/agent/u,
  );
  assert.match(source, /test "\$\{#TARBALLS\[@\]\}" -eq 5/u);
  assert.doesNotMatch(source, /packages\/telemetry|maiaos-telemetry/u);
  assert.doesNotMatch(source, /actions\/cache|pnpm check/u);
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
