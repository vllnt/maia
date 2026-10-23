import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { parse } from "yaml";

import { minimumNpm, publishBudgetMilliseconds } from "./publish-npm.mjs";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const workflowPath = `${repositoryRoot}/.github/workflows/publish.yml`;
const source = readFileSync(workflowPath, "utf8");

/** @param {unknown} value @returns {Record<string, unknown>} */
const requireRecord = (value) => {
  assert.equal(typeof value, "object");
  assert.ok(value && !Array.isArray(value));
  return /** @type {Record<string, unknown>} */ (value);
};

const workflow = requireRecord(/** @type {unknown} */ (parse(source)));

/** @param {string} name */
const workflowJob = (name) => requireRecord(requireRecord(workflow.jobs)[name]);

/** @param {string} name */
const stepsOf = (name) => {
  const { steps } = workflowJob(name);
  assert.ok(Array.isArray(steps));
  return steps.map(requireRecord);
};

/** @param {string} name */
const commandsOf = (name) =>
  stepsOf(name)
    .map((step) => step.run)
    .filter((run) => typeof run === "string");

/** @param {string} job @param {RegExp} pattern */
const stepIndex = (job, pattern) => {
  const index = commandsOf(job).findIndex((run) => pattern.test(run));
  assert.ok(index >= 0, `${job} runs ${String(pattern)}`);
  return index;
};

void test("offers canary and nightly only, never a stable or next release", () => {
  const triggers = requireRecord(workflow.on);
  assert.deepEqual(Object.keys(triggers), [
    "workflow_run",
    "workflow_dispatch",
  ]);
  assert.deepEqual(triggers.workflow_run, {
    branches: ["main"],
    types: ["completed"],
    workflows: ["CI"],
  });
  const inputs = requireRecord(
    requireRecord(triggers.workflow_dispatch).inputs,
  );
  assert.deepEqual(requireRecord(inputs.channel).options, [
    "canary",
    "nightly",
  ]);
  assert.doesNotMatch(source, /--tag[\s=]+latest|dist-tag add[^\n]*latest/u);
});

void test("runs a nightly only behind its switch, after a green push to main", () => {
  const condition = String(workflowJob("plan").if);
  [
    /inputs\.channel == 'canary' \|\| vars\.NIGHTLY_ENABLED == 'true'/u,
    /workflow_run' &&\s+vars\.NIGHTLY_ENABLED == 'true'/u,
    /workflow_run\.conclusion == 'success'/u,
    /workflow_run\.event == 'push'/u,
    /head_repository\.full_name == github\.repository/u,
  ].forEach((pattern) => {
    assert.match(condition, pattern);
  });
  assert.match(
    commandsOf("plan").join("\n"),
    /release-plan\.mjs --channel "\$RELEASE_CHANNEL" --sha "\$RELEASE_SHA"/u,
  );
});

void test("never lets a run that publishes nothing replace a queued one", () => {
  const concurrency = requireRecord(workflow.concurrency);
  assert.equal(concurrency["cancel-in-progress"], false);
  assert.match(
    String(concurrency.group),
    /\(inputs\.dry-run \|\| \(github\.event_name == 'workflow_run' && \(github\.event\.workflow_run\.conclusion != 'success' \|\| github\.event\.workflow_run\.event != 'push'\)\)\) && github\.run_id \|\| inputs\.channel \|\| 'nightly'/u,
  );
});

void test("builds once, tests the tarballs, then publishes those bytes", () => {
  assert.deepEqual(Object.keys(requireRecord(workflow.jobs)), [
    "plan",
    "build",
    "publish",
    "verify",
    "release",
    "promote",
  ]);
  assert.ok(
    stepIndex("build", /pnpm --filter @maiaos\/node\.\.\./u) <
      stepIndex("build", /npm-packages\.mjs prepare --version/u),
  );
  assert.ok(
    stepIndex("build", /npm-packages\.mjs verify/u) <
      stepIndex("build", /installed-lifecycle\.mjs [^\n]*--lifecycle/u),
  );
  assert.ok(
    stepIndex("publish", /sha256sum --check --strict SHA256SUMS/u) <
      stepIndex("publish", /publish-npm\.mjs publish/u),
  );
  assert.equal(workflowJob("publish").if, "inputs.dry-run != true");
});

void test("bounds every publish step so its setup and the script's budget fit the job", () => {
  const minutes = stepsOf("publish").map((step) =>
    Number(step["timeout-minutes"]),
  );
  assert.ok(
    minutes.every((value) => value > 0),
    "every step has a timeout",
  );
  const total = minutes.reduce((sum, value) => sum + value, 0);
  assert.ok(total <= Number(workflowJob("publish")["timeout-minutes"]));
  const script = minutes.at(-1) ?? 0;
  assert.ok(script * 60_000 >= publishBudgetMilliseconds + 60_000);
});

void test("installs the published release before tagging it, and tags it before promoting it", () => {
  [
    ["verify", ["plan", "publish"]],
    ["release", ["plan", "verify"]],
    ["promote", ["plan", "release"]],
  ].forEach(([name, needs]) => {
    assert.deepEqual(workflowJob(String(name)).needs, needs);
  });
  assert.match(
    commandsOf("verify").join("\n"),
    /installed-lifecycle\.mjs --version "\$VERSION"$/u,
  );
});

void test("moves latest only for a nightly that installed and got its tag", () => {
  const promote = workflowJob("promote");
  assert.equal(promote.if, "needs.plan.outputs.channel == 'nightly'");
  assert.match(commandsOf("promote").join("\n"), /publish-npm\.mjs promote/u);
  ["publish", "verify", "release"].forEach((name) => {
    assert.doesNotMatch(commandsOf(name).join("\n"), /promote/u);
  });
});

void test("tags canary and nightly versions only", () => {
  const command = commandsOf("release").join("\n");
  assert.match(command, /\*-canary\.\* \| \*-nightly\.\*\) ;;/u);
  assert.ok(command.indexOf("exit 1") < command.indexOf("gh release create"));
  assert.match(command, /--prerelease/u);
});

void test("publishes through OIDC with no stored credential", () => {
  assert.doesNotMatch(
    source,
    /secrets\.|NPM_TOKEN|NODE_AUTH_TOKEN|registry-url|--provenance(?!=false)/u,
  );
  ["publish", "promote"].forEach((name) => {
    const job = workflowJob(name);
    assert.equal(job["runs-on"], "ubuntu-latest");
    assert.deepEqual(job.permissions, {
      contents: "read",
      ["id-token"]: "write",
    });
  });
  ["plan", "build", "verify", "release"].forEach((name) => {
    assert.doesNotMatch(
      JSON.stringify(workflowJob(name).permissions ?? {}),
      /id-token/u,
    );
  });
  assert.deepEqual(workflowJob("release").permissions, { contents: "write" });
  assert.deepEqual(workflow.permissions, { contents: "read" });
});

void test("uses pnpm everywhere but the two OIDC registry writes", () => {
  const npmCommand = /(?<![\w-])np[mx](?![\w-])/u;
  Object.keys(requireRecord(workflow.jobs)).forEach((name) => {
    const writes = name === "publish" || name === "promote";
    const commands = commandsOf(name);
    assert.equal(commands.join("\n").includes("publish-npm.mjs"), writes, name);
    assert.deepEqual(
      commands.filter((run) => npmCommand.test(run)),
      writes ? [`npm install --global npm@${minimumNpm.join(".")}`] : [],
      name,
    );
  });
  const scripts = readdirSync(`${repositoryRoot}/scripts/release`).filter(
    (file) =>
      file.endsWith(".mjs") &&
      !file.endsWith(".test.mjs") &&
      file !== "publish-npm.mjs",
  );
  assert.ok(scripts.includes("installed-lifecycle.mjs"));
  scripts.forEach((file) => {
    assert.doesNotMatch(
      readFileSync(`${repositoryRoot}/scripts/release/${file}`, "utf8"),
      /["'`](?:[^"'`\s]*\/)?np[mx](?:\.cmd)?["'`]/u,
      file,
    );
  });
});

void test("checks out the planned commit in every job that runs code", () => {
  ["plan", "build", "publish", "verify", "promote"].forEach((name) => {
    const checkout = requireRecord(stepsOf(name)[0]?.with);
    assert.equal(checkout.ref, "${{ env.RELEASE_SHA }}");
    assert.equal(checkout["persist-credentials"], false);
  });
});

void test("splits local check into a quality graph and package tests", () => {
  const scripts = requireRecord(
    requireRecord(
      /** @type {unknown} */ (
        JSON.parse(readFileSync(`${repositoryRoot}/package.json`, "utf8"))
      ),
    ).scripts,
  );
  const check = String(scripts.check);
  assert.match(check, /pnpm check:quality && pnpm test/u);
  assert.match(
    String(scripts["check:quality"]),
    /turbo run lint typecheck build --concurrency=8/u,
  );
  assert.doesNotMatch(check, /pnpm lint && pnpm typecheck/u);
});
