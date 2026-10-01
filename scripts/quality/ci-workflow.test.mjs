import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { parse } from "yaml";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const workflow = /** @type {Record<string, unknown>} */ (
  parse(readFileSync(`${repositoryRoot}/.github/workflows/ci.yml`, "utf8"))
);
const rootManifest = /** @type {{ scripts: Record<string, string> }} */ (
  JSON.parse(readFileSync(`${repositoryRoot}/package.json`, "utf8"))
);
const cacheAction = "actions/cache@0400d5f644dc74513175e3cd8d07132dd4860809";
const exactCacheKey =
  "turbo-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml', 'turbo.json') }}-${{ github.sha }}";
const scopeScript = "node scripts/quality/change-scope.mjs";

/** Jobs that run change-scope and so need the merge commit's base parent. */
const scopedJobs = ["quality", "test", "client-e2e"];

/** @param {unknown} value @returns {Record<string, unknown>} */
const requireRecord = (value) => {
  assert.equal(typeof value, "object");
  assert.ok(value && !Array.isArray(value));
  return /** @type {Record<string, unknown>} */ (value);
};

/** Every CI job, in workflow order. */
const workflowJobs = [
  "quality",
  "test",
  "client-e2e",
  "native-host-linux",
  "native-host-macos",
];
/** @param {string} name */
const workflowJob = (name) => requireRecord(requireRecord(workflow.jobs)[name]);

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

/** @param {Record<string, unknown>} job */
const cacheConfiguration = (job) => {
  const step = workflowStep(job, "Restore Turborepo cache");
  assert.equal(step.uses, cacheAction);
  return requireRecord(step.with);
};

/** @returns {ReadonlyArray<Record<string, unknown>>} */
const testShards = () => {
  const strategy = requireRecord(workflowJob("test").strategy);
  const matrix = requireRecord(strategy.matrix);
  assert.ok(Array.isArray(matrix.include));
  return matrix.include.map(requireRecord);
};

void test("keeps exact CI triggers, statuses, and obsolete-run cancellation", () => {
  const triggers = requireRecord(workflow.on);
  assert.deepEqual(Object.keys(triggers), ["pull_request", "push"]);
  assert.equal(Reflect.get(triggers, "pull_request") ?? false, false);
  assert.deepEqual(requireRecord(triggers.push), { branches: ["main"] });

  const concurrency = requireRecord(workflow.concurrency);
  assert.equal(concurrency["cancel-in-progress"], true);
  assert.equal(
    concurrency.group,
    "ci-${{ github.workflow }}-${{ github.ref }}",
  );
  assert.deepEqual(requireRecord(workflow.permissions), { contents: "read" });

  assert.deepEqual(Object.keys(requireRecord(workflow.jobs)), workflowJobs);
  assert.deepEqual(
    ["quality", "test", "client-e2e"].map((name) => {
      const job = workflowJob(name);
      return [job.name, job["runs-on"]];
    }),
    [
      ["Format, lint, typecheck, build", "ubuntu-latest"],
      ["Package tests (${{ matrix.shard }})", "ubuntu-latest"],
      ["Client renderer E2E", "ubuntu-latest"],
    ],
  );
});

void test("shares one exact-revision Turbo cache after the quality build", () => {
  const quality = workflowJob("quality");
  const packageTests = workflowJob("test");
  const clientE2e = workflowJob("client-e2e");
  assert.equal(packageTests.needs, "quality");
  assert.equal(clientE2e.needs, "quality");

  [quality, packageTests, clientE2e].forEach((job) => {
    const cache = cacheConfiguration(job);
    assert.equal(cache.key, exactCacheKey);
    assert.equal(cache.path, ".cache/turbo");
    assert.equal(
      cache["restore-keys"],
      "turbo-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml', 'turbo.json') }}-\n" +
        "turbo-${{ runner.os }}-\n",
    );
  });

  assert.equal(
    workflowStep(quality, "Run quality check").run,
    "pnpm check:quality",
  );
  assert.equal(
    workflowStep(packageTests, "Run package tests").run,
    "${{ matrix.command }}",
  );
});

void test("keeps the pull-request merge commit's base parent for change scoping", () => {
  scopedJobs.forEach((name) => {
    const checkout = requireRecord(
      workflowStep(workflowJob(name), "Check out source").with,
    );
    assert.equal(checkout["fetch-depth"], 2, name);
    assert.equal(checkout["persist-credentials"], false, name);
  });
  assert.match(
    rootManifest.scripts["check:quality"] ?? "",
    /^pnpm check:static && node scripts\/quality\/change-scope\.mjs turbo run lint typecheck build /u,
  );
});

void test("test shards together run exactly the pnpm test gate", () => {
  assert.equal(
    rootManifest.scripts.test,
    "pnpm test:tooling && turbo run test --concurrency=8",
  );
  const strategy = requireRecord(workflowJob("test").strategy);
  assert.equal(strategy["fail-fast"], false);
  const commands = testShards().map(({ command }) => String(command));
  assert.deepEqual(commands[0]?.split(" && "), [
    "pnpm test:tooling",
    `${scopeScript} --exclude @maiaos/node turbo run test --concurrency=8`,
  ]);
  const nodeShards = commands.slice(1);
  assert.ok(nodeShards.length > 0);
  nodeShards.forEach((command, index) => {
    assert.equal(
      command,
      `${scopeScript} --include @maiaos/node turbo run test -- --shard=${String(index + 1)}/${String(nodeShards.length)}`,
    );
  });
  assert.equal(
    new Set(testShards().map(({ shard }) => shard)).size,
    commands.length,
  );
});

void test("runs E2E work when the client renderer is in the change scope", () => {
  const clientE2e = workflowJob("client-e2e");
  const scope = workflowStep(
    clientE2e,
    "Decide whether the client renderer changed",
  );
  assert.equal(scope.id, "scope");
  assert.equal(
    scope.run,
    `${scopeScript} --include @maiaos/client --github-output plan`,
  );
  const guarded = [
    "Restore Playwright browsers",
    "Install Playwright browsers",
    "Restore exact client build and run E2E",
  ];
  guarded.forEach((name) => {
    assert.equal(
      workflowStep(clientE2e, name).if,
      "steps.scope.outputs.run == 'true'",
    );
  });
  assert.equal(workflowStep(clientE2e, guarded[0] ?? "").uses, cacheAction);
});

void test("materializes the quality job's exact client build before E2E", () => {
  const clientE2e = workflowJob("client-e2e");
  assert.match(
    /** @type {string} */ (
      workflowStep(clientE2e, "Install Playwright browsers").run
    ),
    /playwright install --with-deps chromium webkit/u,
  );
  const command = /** @type {string} */ (
    workflowStep(clientE2e, "Restore exact client build and run E2E").run
  );
  assert.match(command, /turbo run build --filter=@maiaos\/client/u);
  assert.match(command, /@maiaos\/client exec playwright test/u);
  assert.doesNotMatch(command, /test:e2e/u);
});

void test("starts the macOS runner when the Node changed", () => {
  // macOS minutes cost ten Linux minutes, so a pull request that leaves the
  // Node and its dependencies untouched skips the job; main always runs it.
  const macos = workflowJob("native-host-macos");
  assert.equal(macos.needs, "quality");
  assert.equal(macos.if, "needs.quality.outputs.node == 'true'");
  const quality = workflowJob("quality");
  assert.deepEqual(quality.outputs, {
    node: "${{ steps.node-scope.outputs.run }}",
  });
  assert.match(
    /** @type {string} */ (
      workflowStep(quality, "Decide whether the Node changed").run
    ),
    /change-scope\.mjs --include @maiaos\/node --github-output plan/u,
  );
});

void test("checks both native process hosts on their own operating systems", () => {
  const linux = workflowJob("native-host-linux");
  const macos = workflowJob("native-host-macos");
  assert.equal(linux["runs-on"], "ubuntu-latest");
  assert.equal(macos["runs-on"], "macos-15");
  assert.equal(linux.needs, undefined);
  assert.match(
    /** @type {string} */ (
      workflowStep(
        linux,
        "Build, analyze, fuzz and run every lifecycle scenario",
      ).run
    ),
    /run-linux-host-checks\.sh/u,
  );
  assert.match(
    /** @type {string} */ (
      workflowStep(macos, "Run process-resource tests").run
    ),
    /vitest run src\/runtime\/process\/resource/u,
  );
});
