import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { parse } from "yaml";

import { isolatedGitFixtureEnvironment } from "../lib/git-fixture-environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import { checkChangelog, renderChangelog } from "./changelog.mjs";
import { minimumNpm, publishBudgetMilliseconds } from "./publish-npm.mjs";
import {
  buildReferenceAssets,
  CHANGELOG_NAME,
  DOCS_BUNDLE_NAME,
  REFERENCE_INDEX_NAME,
} from "./reference-assets.mjs";
import { mayPublish } from "./release-plan.mjs";
import { archiveOf } from "./web-release.mjs";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const workflowPath = `${repositoryRoot}/.github/workflows/publish.yml`;
const source = readFileSync(workflowPath, "utf8");

/** @param {unknown} value @returns {Record<string, unknown>} */
const requireRecord = (value) => {
  assert.equal(typeof value, "object");
  assert.ok(value && !Array.isArray(value));
  return /** @type {Record<string, unknown>} */ (value);
};

// The release job reads pull requests to fill the changelog and pushes the tag.
const releasePermissions = { contents: "write", ["pull-requests"]: "read" };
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

void test("publishes canary only, never a nightly, stable or next release, and names latest only through its script", () => {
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
  assert.deepEqual(Object.keys(inputs), ["dry-run"]);
  assert.equal(requireRecord(workflow.env).RELEASE_CHANNEL, "canary");
  assert.doesNotMatch(
    source.replaceAll(/^\s*#.*$/gmu, ""),
    /nightly|NIGHTLY|promote/iu,
  );
  assert.doesNotMatch(source, /--tag[\s=]+latest|dist-tag add[^\n]*latest/u);
});

void test("plans a canary only for a dispatch or a green push to main of this repository", () => {
  assert.equal(
    workflowJob("plan").if,
    "github.event_name == 'workflow_dispatch' || (github.event_name == 'workflow_run' && github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push' && github.event.workflow_run.head_repository.full_name == github.repository)",
  );
  assert.match(
    commandsOf("plan").join("\n"),
    /release-plan\.mjs --channel "\$RELEASE_CHANNEL" --sha "\$RELEASE_SHA" --ref "\$GITHUB_REF" --dry-run "\$DRY_RUN"$/u,
  );
});

void test("never lets a run that publishes nothing replace a queued one", () => {
  const concurrency = requireRecord(workflow.concurrency);
  assert.equal(concurrency["cancel-in-progress"], false);
  assert.equal(
    concurrency.group,
    "publish-${{ (inputs.dry-run || github.ref != 'refs/heads/main' || (github.event_name == 'workflow_run' && (github.event.workflow_run.conclusion != 'success' || github.event.workflow_run.event != 'push'))) && github.run_id || 'canary' }}",
  );
});

/** @param {string} job @param {RegExp} pattern */
const stepRunning = (job, pattern) => {
  const step = stepsOf(job).find(({ run }) => pattern.test(String(run)));
  assert.ok(step, `${job} runs ${String(pattern)}`);
  return step;
};

/** @param {string} job @param {string} action */
const stepUsing = (job, action) => {
  const step = stepsOf(job).find(({ uses }) =>
    String(uses).startsWith(`actions/${action}@`),
  );
  assert.ok(step, `${job} uses actions/${action}`);
  return step;
};

/** @param {string} job @param {Record<string, unknown>} step */
const stepPosition = (job, step) => stepsOf(job).indexOf(step);

void test("builds once, tests the tarballs, then publishes those bytes", () => {
  assert.deepEqual(Object.keys(requireRecord(workflow.jobs)), [
    "plan",
    "linux-host",
    "darwin-host",
    "build",
    "test-linux",
    "publish",
    "verify",
    "release",
    "latest",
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
  assert.deepEqual(workflowJob("publish").needs, [
    "plan",
    "build",
    "test-linux",
  ]);
});

void test("compiles the Linux process host from the release commit on the Linux pool", () => {
  const job = workflowJob("linux-host");
  assert.equal(job["runs-on"], "linux-2vcpu");
  assert.equal(job.needs, "plan");
  assert.equal(job.if, "needs.plan.outputs.publish == 'true'");
  const compile = stepRunning("linux-host", /build-linux-process-host\.mjs/u);
  assert.match(
    String(compile.run),
    /^node services\/node\/scripts\/build-linux-process-host\.mjs --output services\/node\/dist\/bin\/maia-process-host-linux-x64$/u,
  );
  assert.deepEqual(compile.env, {
    ["MAIA_SOURCE_REVISION"]: "${{ env.RELEASE_SHA }}",
  });
  const upload = requireRecord(stepUsing("linux-host", "upload-artifact").with);
  assert.equal(upload.name, "linux-process-host");
  assert.equal(upload["if-no-files-found"], "error");
  assert.equal(
    upload.path,
    "services/node/dist/bin/maia-process-host-linux-x64\nservices/node/dist/bin/maia-process-host-linux-x64.build.json\n",
  );
});

void test("compiles the macOS process host only on a configured self-hosted macOS runner", () => {
  const job = workflowJob("darwin-host");
  assert.equal(job["runs-on"], "${{ vars.MAIA_MACOS_RUNNER }}");
  assert.equal(job.needs, "plan");
  assert.equal(
    job.if,
    "needs.plan.outputs.publish == 'true' && vars.MAIA_MACOS_RUNNER != ''",
  );
  const compile = stepRunning("darwin-host", /build-process-host\.mjs/u);
  assert.match(
    String(compile.run),
    /^node services\/node\/scripts\/build-process-host\.mjs --output services\/node\/dist\/bin\/maia-process-host-darwin-arm64$/u,
  );
  assert.deepEqual(compile.env, {
    ["MAIA_SOURCE_REVISION"]: "${{ env.RELEASE_SHA }}",
  });
  const upload = requireRecord(
    stepUsing("darwin-host", "upload-artifact").with,
  );
  assert.equal(upload.name, "darwin-process-host");
  assert.equal(upload["if-no-files-found"], "error");
  assert.equal(
    upload.path,
    "services/node/dist/bin/maia-process-host-darwin-arm64\nservices/node/dist/bin/maia-process-host-darwin-arm64.build.json\n",
  );
});

void test("builds the tarballs on the Linux pool, with the macOS host only when it was built", () => {
  const job = workflowJob("build");
  assert.equal(job["runs-on"], "linux-2vcpu");
  // A skipped macOS job leaves a package with the linux-x64 host alone; a
  // failed one stops the build.
  assert.equal(
    job.if,
    "!cancelled() && needs.plan.outputs.publish == 'true' && needs.linux-host.result == 'success' && (needs.darwin-host.result == 'success' || needs.darwin-host.result == 'skipped')",
  );
  const darwin = stepsOf("build").find(
    ({ with: inputs }) =>
      requireRecord(inputs ?? {}).name === "darwin-process-host",
  );
  assert.ok(darwin);
  assert.equal(darwin.if, "needs.darwin-host.result == 'success'");
  assert.deepEqual(darwin.with, {
    name: "darwin-process-host",
    path: ".artifacts/darwin-process-host",
  });
  const notice = stepRunning("build", /linux-x64 only/u);
  assert.equal(notice.if, "needs.darwin-host.result != 'success'");
});

void test("embeds the process hosts in the build, pinned to the release commit", () => {
  assert.deepEqual(workflowJob("build").needs, [
    "plan",
    "linux-host",
    "darwin-host",
  ]);
  const download = stepUsing("build", "download-artifact");
  assert.deepEqual(download.with, {
    name: "linux-process-host",
    path: ".artifacts/linux-process-host",
  });
  const compile = stepRunning("build", /pnpm --filter @maiaos\/node\.\.\./u);
  assert.ok(stepPosition("build", download) < stepPosition("build", compile));
  assert.deepEqual(compile.env, {
    ["MAIA_NODE_PREBUILT_DARWIN_PROCESS_HOST"]:
      "${{ needs.darwin-host.result == 'success' && format('{0}/.artifacts/darwin-process-host/maia-process-host-darwin-arm64', github.workspace) || '' }}",
    ["MAIA_NODE_PREBUILT_LINUX_PROCESS_HOST"]:
      "${{ github.workspace }}/.artifacts/linux-process-host/maia-process-host-linux-x64",
    ["MAIA_RELEASE_BUILD"]: "1",
    ["MAIA_RELEASE_VERSION"]: "${{ needs.plan.outputs.version }}",
    ["MAIA_SOURCE_REVISION"]: "${{ env.RELEASE_SHA }}",
  });
});

void test("builds without test hooks and scans the packed tarballs for them before the lifecycle runs", () => {
  const scan = /test-switch-scan\.mjs --directory "\$ARTIFACTS"$/u;
  assert.ok(
    stepIndex("build", /npm-packages\.mjs verify/u) < stepIndex("build", scan),
  );
  assert.ok(
    stepIndex("build", scan) <
      stepIndex("build", /installed-lifecycle\.mjs [^\n]*--lifecycle/u),
  );
});

void test("tests the packed tarballs on Linux before anything publishes", () => {
  const job = workflowJob("test-linux");
  assert.equal(job["runs-on"], "linux-2vcpu");
  assert.deepEqual(job.needs, ["plan", "build"]);
  assert.deepEqual(
    requireRecord(stepUsing("test-linux", "download-artifact").with),
    {
      name: "npm-${{ needs.plan.outputs.version }}",
      path: ".artifacts/npm",
    },
  );
  assert.ok(
    stepIndex("test-linux", /sha256sum --check --strict SHA256SUMS/u) <
      stepIndex("test-linux", /installed-lifecycle\.mjs/u),
  );
  assert.match(
    commandsOf("test-linux").join("\n"),
    /installed-lifecycle\.mjs --version "\$VERSION" --directory "\$ARTIFACTS" --lifecycle\s*$/u,
  );
});

void test("runs the Linux lifecycle in a delegated cgroup so the Node reports hard containment", () => {
  ["build", "test-linux"].forEach((name) => {
    const run = commandsOf(name).find((command) =>
      command.includes("installed-lifecycle.mjs"),
    );
    assert.match(String(run), /systemd-run [^]*-p Delegate=yes/u, name);
    assert.match(String(run), /--uid=\$\(id -u\)/u, name);
  });
});

void test("starts the installed Node with a Node.js that only the runner can write", () => {
  // A runner image may keep the tool cache world-writable, and the Node refuses
  // a runtime that group or others can write. The build and test-linux jobs
  // start it, and a step env of RUNNER_TOOL_CACHE does not move setup-node off it.
  ["build", "test-linux"].forEach((job) => {
    const steps = stepsOf(job);
    const setup = steps.indexOf(stepUsing(job, "setup-node"));
    const copy = steps.findIndex(
      ({ run }) => typeof run === "string" && run.includes("cp -R"),
    );
    const lifecycle = steps.findIndex(
      ({ run }) =>
        typeof run === "string" && run.includes("installed-lifecycle.mjs"),
    );
    assert.ok(setup >= 0 && copy > setup && lifecycle > copy);
    const run = String(steps[copy]?.run);
    assert.ok(run.includes("umask 022"));
    assert.ok(run.indexOf("umask 022") < run.indexOf("cp -R"));
    assert.match(run, /\$RUNNER_TEMP\/node\/bin" >> "\$GITHUB_PATH"/u);
  });
});

void test("hands the compiled helper to the build under the path it was compiled at", () => {
  const upload = requireRecord(stepUsing("linux-host", "upload-artifact").with);
  const [helper] = String(upload.path).split("\n");
  const download = requireRecord(stepUsing("build", "download-artifact").with);
  assert.match(
    String(stepRunning("linux-host", /build-linux-process-host/u).run),
    new RegExp(`--output ${String(helper)}$`, "u"),
  );
  assert.equal(
    requireRecord(stepRunning("build", /pnpm --filter/u).env)
      .MAIA_NODE_PREBUILT_LINUX_PROCESS_HOST,
    [
      "${{ github.workspace }}",
      String(download.path),
      basename(String(helper)),
    ].join("/"),
  );
});

void test("lets nothing skip or ignore the Linux test", () => {
  const job = workflowJob("test-linux");
  // It runs whenever the build passed, also after a skipped macOS host job.
  assert.equal(job.if, "!cancelled() && needs.build.result == 'success'");
  assert.equal(job["continue-on-error"], undefined);
  stepsOf("test-linux").forEach((step) => {
    assert.equal(step.if, undefined);
    assert.equal(step["continue-on-error"], undefined);
  });
});

void test("pins every action to a full commit", () => {
  const actions = Object.keys(requireRecord(workflow.jobs)).flatMap((name) =>
    stepsOf(name)
      .map(({ uses }) => uses)
      .filter((uses) => uses !== undefined),
  );
  assert.ok(actions.length > 0);
  actions.forEach((uses) => {
    assert.match(String(uses), /^[\w-]+\/[\w-]+@[0-9a-f]{40}$/u);
  });
});

void test("covers the tarballs and the install lockfile by one digest list, after the lifecycle wrote it", () => {
  assert.ok(
    stepIndex("build", /installed-lifecycle\.mjs [^\n]*--lifecycle/u) <
      stepIndex(
        "build",
        /sha256sum -- \*\.tgz maia-install\.json > SHA256SUMS/u,
      ),
  );
  assert.doesNotMatch(
    commandsOf("build").join("\n"),
    /sha(?:256sum|sum -a 256) -- \*\.tgz > SHA256SUMS/u,
  );
});

const WEB_BUILD = /^pnpm --filter @maiaos\/web build$/u;
const WEB_PACK =
  /^node scripts\/release\/web-release\.mjs pack --standalone apps\/web\/\.next\/standalone --version "\$VERSION" --directory "\$WEB"$/u;
const WEB_DIGEST_COPY =
  /^cp "\$WEB\/maia-web\.release\.digest\.json" services\/node\/dist\/bin\/$/u;
const NODE_PACK =
  /pnpm --dir "\$DIRECTORY" pack --pack-destination "\$ARTIFACTS"/u;
const WEB_VERIFY =
  /^node scripts\/release\/web-release\.mjs verify --directory "\$WEB" --node-tarball "\$ARTIFACTS\/maiaos-node-\$VERSION\.tgz" --version "\$VERSION"$/u;
const WEB_SUMS =
  /^\(cd "\$WEB" && sha256sum -- "maia-web-\$VERSION\.tgz" maia-web\.release\.digest\.json > maia-web\.SHA256SUMS\)$/u;

void test("builds the web app, packs it, and puts its digest in the Node package before that package is packed", () => {
  const order = [
    stepIndex("build", /pnpm --filter @maiaos\/node\.\.\./u),
    stepIndex("build", WEB_BUILD),
    stepIndex("build", WEB_PACK),
    stepIndex("build", WEB_DIGEST_COPY),
    stepIndex("build", NODE_PACK),
    stepIndex("build", WEB_VERIFY),
  ];
  assert.ok(
    order.every((position, index) => position > (order[index - 1] ?? -1)),
    `the build runs the web steps in order: ${order.join(" < ")}`,
  );
  assert.ok(
    stepIndex("build", WEB_BUILD) <
      stepIndex("build", /npm-packages\.mjs prepare --version/u),
    "pnpm refuses to run scripts once the manifests change",
  );
  assert.ok(
    stepIndex("build", WEB_VERIFY) <
      stepIndex("build", /installed-lifecycle\.mjs [^\n]*--lifecycle/u),
  );
});

void test("fixes the web build identifier to the release commit and lets no web step be skipped", () => {
  assert.deepEqual(requireRecord(stepRunning("build", WEB_BUILD).env), {
    ["MAIA_SOURCE_REVISION"]: "${{ env.RELEASE_SHA }}",
  });
  [WEB_BUILD, WEB_PACK, WEB_DIGEST_COPY, WEB_VERIFY, WEB_SUMS].forEach(
    (pattern) => {
      const step = stepRunning("build", pattern);
      assert.equal(step.if, undefined, String(pattern));
      assert.equal(step["continue-on-error"], undefined, String(pattern));
    },
  );
});

void test("keeps the web archive out of the npm tarball directory and covers it by a second digest list", () => {
  [workflowJob("build"), workflowJob("release")].forEach((job) => {
    const environment = requireRecord(job.env);
    assert.equal(environment.WEB, "${{ github.workspace }}/.artifacts/web");
    assert.ok(!environment.WEB.startsWith(String(environment.ARTIFACTS)));
  });
  assert.ok(
    stepIndex("build", WEB_PACK) < stepIndex("build", WEB_SUMS),
    "the second list covers the packed archive",
  );
  ["test-linux", "publish"].forEach((job) => {
    assert.match(
      commandsOf(job).join("\n"),
      /sha256sum --check --strict SHA256SUMS/u,
    );
    assert.doesNotMatch(commandsOf(job).join("\n"), /maia-web/u, job);
  });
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
  const script = Number(
    stepRunning("publish", /publish-npm\.mjs publish/u)["timeout-minutes"],
  );
  assert.ok(script * 60_000 >= publishBudgetMilliseconds + 60_000);
});

void test("installs the published release before tagging it, and tags it", () => {
  [
    ["verify", ["plan", "publish"]],
    ["release", ["plan", "verify"]],
  ].forEach(([name, needs]) => {
    assert.deepEqual(workflowJob(String(name)).needs, needs);
  });
  assert.match(
    commandsOf("verify").join("\n"),
    /installed-lifecycle\.mjs --version "\$VERSION"$/u,
  );
});

/**
 * Whether a job condition holds, for conditions made of `!cancelled()` and
 * `&&` comparisons of a context value with `true` or a string, which is all
 * the workflow uses. A run here is never cancelled, and a needed job's result
 * is `success` unless the context says otherwise.
 * @param {unknown} condition @param {Readonly<Record<string, unknown>>} context
 */
const holds = (condition, context) => {
  assert.equal(typeof condition, "string", "the job has a condition");
  return String(condition)
    .split(" && ")
    .filter((comparison) => comparison !== "!cancelled()")
    .every((comparison) => {
      const match = /^(\S+) (==|!=) (true|'[^']*')$/u.exec(comparison);
      assert.ok(match, `${comparison} is a comparison this test evaluates`);
      const [, name = "", operator, literal = ""] = match;
      const expected = literal === "true" ? true : literal.slice(1, -1);
      const value =
        name in context || !/^needs\.[\w-]+\.result$/u.test(name)
          ? context[name]
          : "success";
      return (value === expected) === (operator === "==");
    });
};

/**
 * Which mutating jobs run for a run of `ref`, with the plan's own verdict.
 * @param {Readonly<{ dryRun?: boolean; moveLatest?: string; ref: string }>} run
 */
const mutatingJobsRunning = ({ dryRun, moveLatest, ref }) => {
  const context = {
    ["github.ref"]: ref,
    ["inputs.dry-run"]: dryRun,
    ["needs.plan.outputs.release"]: String(
      mayPublish({ dryRun: dryRun === true, ref }),
    ),
    ["vars.MAIA_MOVE_LATEST"]: moveLatest,
  };
  const publish = holds(workflowJob("publish").if, context);
  const release = publish && holds(workflowJob("release").if, context);
  return {
    latest: release && holds(workflowJob("latest").if, context),
    publish,
    release,
  };
};

const everything = { latest: true, publish: true, release: true };
const canary = { latest: false, publish: true, release: true };
const nothing = { latest: false, publish: false, release: false };
const move = "true";
const mainRef = "refs/heads/main";
const branchRef = "refs/heads/feat/my-change";
/** The runs the mutating-job rule covers, with the jobs each one runs. */
const mutatingRuns = /** @type {const} */ ([
  ["a green push to main", { ref: mainRef }, canary],
  ["a dispatch from main", { dryRun: false, ref: mainRef }, canary],
  [
    "a push to main that moves latest",
    { moveLatest: move, ref: mainRef },
    everything,
  ],
  [
    "a push to main with latest held",
    { moveLatest: "false", ref: mainRef },
    canary,
  ],
  [
    "a dry run from main",
    { dryRun: true, moveLatest: move, ref: mainRef },
    nothing,
  ],
  [
    "a dispatch from a branch",
    { dryRun: false, moveLatest: move, ref: branchRef },
    nothing,
  ],
  [
    "a dry run from a branch",
    { dryRun: true, moveLatest: move, ref: branchRef },
    nothing,
  ],
]);

void test("publishes for a real run of main, and moves latest when MAIA_MOVE_LATEST is true", () => {
  mutatingRuns.forEach(([name, run, expected]) => {
    assert.deepEqual(mutatingJobsRunning(run), expected, name);
  });
});

void test("every mutating job repeats the whole rule, even when the jobs before it succeeded", () => {
  const main = "refs/heads/main";
  const branch = "refs/heads/feat/my-change";
  [
    { dryRun: false, ref: main, runs: true },
    { dryRun: true, ref: main, runs: false },
    { dryRun: false, ref: branch, runs: false },
    { dryRun: true, ref: branch, runs: false },
  ].forEach(({ dryRun, ref, runs }) => {
    const afterEverything = {
      ["github.ref"]: ref,
      ["inputs.dry-run"]: dryRun,
      ["needs.plan.outputs.release"]: "true",
      ["vars.MAIA_MOVE_LATEST"]: "true",
    };
    ["publish", "release", "latest"].forEach((name) => {
      assert.equal(
        holds(workflowJob(name).if, afterEverything),
        runs,
        `${name} for ${ref} with dry-run ${String(dryRun)}`,
      );
    });
  });
});

const skippedDarwin = {
  ["github.ref"]: "refs/heads/main",
  ["inputs.dry-run"]: false,
  ["needs.darwin-host.result"]: "skipped",
  ["needs.plan.outputs.release"]: "true",
};

void test("runs every job after the build when the macOS host job is skipped", () => {
  // Without a status function, a skipped job upstream skips its dependents;
  // the 21 November run built the tarballs and then skipped everything after.
  ["test-linux", "publish", "verify", "release"].forEach((name) => {
    const condition = String(workflowJob(name).if);
    assert.ok(condition.startsWith("!cancelled() && needs."), name);
    assert.ok(holds(condition, skippedDarwin), name);
  });
});

void test("runs no job after one it needs failed", () => {
  ["test-linux", "publish", "verify", "release", "latest"].forEach((name) => {
    const needs = [workflowJob(name).needs]
      .flat()
      .filter((job) => job !== "plan");
    needs.forEach((job) => {
      assert.ok(
        String(workflowJob(name).if).includes(
          `needs.${String(job)}.result == 'success'`,
        ),
        `${name} requires ${String(job)} to succeed`,
      );
      assert.equal(
        holds(workflowJob(name).if, {
          ...skippedDarwin,
          [`needs.${String(job)}.result`]: "failure",
          ["vars.MAIA_MOVE_LATEST"]: "true",
        }),
        false,
        `${name} after a failed ${String(job)}`,
      );
    });
  });
});

void test("moves latest to a canary only after the release is recorded", () => {
  const job = workflowJob("latest");
  assert.deepEqual(job.needs, ["plan", "release"]);
  assert.deepEqual(workflowJob("release").needs, ["plan", "verify"]);
  assert.deepEqual(workflowJob("verify").needs, ["plan", "publish"]);
  assert.equal(job["runs-on"], "ubuntu-latest");
  assert.deepEqual(job.permissions, {
    contents: "read",
    ["id-token"]: "write",
  });
  assert.deepEqual(commandsOf("latest"), [
    `npm install --global npm@${minimumNpm.join(".")}`,
    'node scripts/release/publish-npm.mjs latest --version "$VERSION"',
  ]);
  assert.equal(
    stepRunning("latest", /publish-npm\.mjs latest/u),
    stepsOf("latest").at(-1),
  );
});

void test("runs on a hosted runner only the job that moves latest over OIDC", () => {
  // npm trusted publishing needs a GitHub-hosted runner (D-276); the Linux
  // pool runs every other job, and the macOS host job runs on the self-hosted
  // macOS runner MAIA_MACOS_RUNNER names, when it names one.
  assert.deepEqual(
    Object.keys(requireRecord(workflow.jobs))
      .filter(
        (name) => !String(workflowJob(name)["runs-on"]).startsWith("linux-"),
      )
      .map((name) => [name, workflowJob(name)["runs-on"]]),
    [
      ["darwin-host", "${{ vars.MAIA_MACOS_RUNNER }}"],
      ["latest", "ubuntu-latest"],
    ],
  );
  assert.equal(workflowJob("release")["runs-on"], "linux-2vcpu");
});

void test("publishes from the self-hosted pool, on the small lane", () => {
  assert.equal(workflowJob("publish")["runs-on"], "linux-2vcpu");
});

void test("the jobs that run before a publish stay off the 4-vCPU lane", () => {
  // They follow every green push to main and take about a minute each; the
  // 4-vCPU lane is the one the CI tests wait for.
  ["plan", "linux-host", "build", "test-linux"].forEach((name) => {
    assert.equal(workflowJob(name)["runs-on"], "linux-2vcpu", name);
  });
});

void test("scopes the publish job to the npm-publish environment and gives it no OIDC token", () => {
  const publish = workflowJob("publish");
  assert.equal(publish.environment, "npm-publish");
  assert.deepEqual(publish.permissions, { contents: "read" });
  assert.doesNotMatch(JSON.stringify(publish), /id-token/u);
});

void test("tags canary versions only", () => {
  const command = commandsOf("release").join("\n");
  assert.match(command, /\*-canary\.\*\) ;;/u);
  assert.ok(command.indexOf("exit 1") < command.indexOf("gh release create"));
  assert.match(command, /--prerelease/u);
});

const TOKEN = "${{ secrets.NPM_TOKEN }}";
const TOKEN_FILE = "${{ runner.temp }}/publish.npmrc";
const MISSING_TOKEN_CHECK =
  'if [ -z "$NPM_TOKEN" ]; then echo "::error::NPM_TOKEN missing"; exit 1; fi\n';
const WRITE_TOKEN_FILE =
  'umask 077\nprintf \'//registry.npmjs.org/:_authToken=%s\\n\' "$NPM_TOKEN" > "$NPM_CONFIG_USERCONFIG"\n';

/** @param {string} name */
const stepNamed = (name) => {
  const step = stepsOf("publish").find((candidate) => candidate.name === name);
  assert.ok(step, name);
  return step;
};

void test("keeps every stored credential out of the workflow except the publish job's npm token", () => {
  // The denylist secret (GEN) holds terms to refuse, no authority to publish.
  assert.doesNotMatch(
    source,
    /secrets\.(?!MAIA_GEN_DENYLIST\b|NPM_TOKEN\b)|NPM_PUBLISH_TOKEN|NODE_AUTH_TOKEN|registry-url|--provenance(?!=false)/u,
  );
  // The token is in no job but publish, and in that job in steps, never in the job env.
  Object.keys(requireRecord(workflow.jobs))
    .filter((name) => name !== "publish")
    .forEach((name) => {
      assert.doesNotMatch(
        JSON.stringify(workflowJob(name)),
        /NPM_TOKEN/u,
        name,
      );
    });
  assert.doesNotMatch(JSON.stringify(workflow.env), /NPM_TOKEN/u);
  assert.deepEqual(Object.keys(requireRecord(workflowJob("publish").env)), [
    "ARTIFACTS",
    "VERSION",
  ]);
});

void test("stops first, and plainly, when the npm token is missing", () => {
  const [first] = stepsOf("publish");
  assert.equal(first?.run, MISSING_TOKEN_CHECK);
  assert.deepEqual(first?.env, { ["NPM_TOKEN"]: TOKEN });
  assert.equal(
    stepPosition("publish", stepUsing("publish", "checkout")),
    1,
    "nothing runs before the check but the check",
  );
});

void test("gives the npm token to two steps through env alone, never the publish script", () => {
  assert.deepEqual(
    stepsOf("publish")
      .filter((step) => requireRecord(step.env ?? {}).NPM_TOKEN !== undefined)
      .map((step) => [step.name, requireRecord(step.env).NPM_TOKEN]),
    [
      ["Stop when the npm token is missing", TOKEN],
      ["Write the npm token to a private config file", TOKEN],
    ],
  );
  // The script refuses a token in its environment. No run body expands an
  // expression, turns tracing on or echoes the token.
  assert.doesNotMatch(
    commandsOf("publish").join("\n"),
    /\$\{\{|set -x|\becho\b[^\n]*\$\{?NPM_TOKEN/u,
  );
});

const CLEANUP = 'rm -rf "$NPM_CONFIG_USERCONFIG" "$RUNNER_TEMP"/maia-publish-*';

void test("writes the npm token to a private file for the publish step, then always deletes every copy", () => {
  const write = stepNamed("Write the npm token to a private config file");
  const publish = stepRunning("publish", /publish-npm\.mjs publish/u);
  const cleanup = stepNamed("Delete every npm token copy");
  assert.equal(write.run, WRITE_TOKEN_FILE);
  assert.equal(cleanup.if, "always()");
  assert.equal(cleanup.run, CLEANUP);
  [write, publish, cleanup].forEach((step) => {
    assert.equal(
      requireRecord(step.env).NPM_CONFIG_USERCONFIG,
      TOKEN_FILE,
      String(step.name),
    );
  });
  // The file lives from the write to the publish alone, and the cleanup is last.
  const steps = stepsOf("publish");
  assert.equal(steps.indexOf(publish), steps.indexOf(write) + 1);
  assert.equal(steps.at(-1), cleanup);
});

void test("installs nothing and runs no package scripts where an npm credential is held", () => {
  // No pnpm, and npm installs nothing but npm itself.
  ["publish", "latest"].forEach((name) => {
    assert.doesNotMatch(
      JSON.stringify(stepsOf(name)),
      /pnpm|npm (?:ci|install|i)\b(?! --global npm@)|run_install|cache-dependency-path/u,
      name,
    );
    // The latest job names no environment: the npm trusted publisher names
    // none, so adding one breaks the match. The actions are the first-party
    // ones alone.
    assert.equal(
      workflowJob(name).environment,
      name === "publish" ? "npm-publish" : undefined,
      name,
    );
    assert.deepEqual(
      stepsOf(name).flatMap((step) =>
        typeof step.uses === "string" ? [step.uses.split("@")[0]] : [],
      ),
      [
        "actions/checkout",
        "actions/setup-node",
        ...(name === "publish" ? ["actions/download-artifact"] : []),
      ],
      name,
    );
  });
});

void test("runs the publish steps in order: check, npm, digests, token file, publish, cleanup", () => {
  assert.deepEqual(commandsOf("publish"), [
    MISSING_TOKEN_CHECK,
    `npm install --global npm@${minimumNpm.join(".")}`,
    "sha256sum --check --strict SHA256SUMS",
    WRITE_TOKEN_FILE,
    'node scripts/release/publish-npm.mjs publish --directory "$ARTIFACTS" --version "$VERSION"',
    CLEANUP,
  ]);
});

void test("puts the publish script's private config directory in the runner temp directory, where the cleanup reaches it", () => {
  // os.tmpdir() follows TMPDIR. A killed script leaves its directory behind, and
  // the cleanup reaches nothing outside the runner temp directory.
  const publish = stepRunning("publish", /publish-npm\.mjs publish/u);
  assert.equal(requireRecord(publish.env).TMPDIR, "${{ runner.temp }}");
  // The cleanup glob names the prefix the script gives its directory.
  assert.match(
    readFileSync(`${repositoryRoot}/scripts/release/publish-npm.mjs`, "utf8"),
    /mkdtempSync\(join\(tmpdir\(\), "maia-publish-"\)\)/u,
  );
});

void test("holds the OIDC token in the latest move alone", () => {
  [
    "plan",
    "linux-host",
    "darwin-host",
    "build",
    "test-linux",
    "publish",
    "verify",
    "release",
  ].forEach((name) => {
    assert.doesNotMatch(
      JSON.stringify(workflowJob(name).permissions ?? {}),
      /id-token/u,
      name,
    );
  });
  assert.deepEqual(workflowJob("release").permissions, releasePermissions);
  assert.deepEqual(workflow.permissions, { contents: "read" });
});

void test("uses pnpm everywhere but the npm registry writes", () => {
  const npmCommand = /(?<![\w-])np[mx](?![\w-])/u;
  Object.keys(requireRecord(workflow.jobs)).forEach((name) => {
    const writes = name === "publish" || name === "latest";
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
  [
    "plan",
    "linux-host",
    "darwin-host",
    "build",
    "test-linux",
    "publish",
    "verify",
    "latest",
  ].forEach((name) => {
    const checkout = requireRecord(stepUsing(name, "checkout").with);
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
    /turbo run lint typecheck build/u,
  );
  assert.doesNotMatch(check, /pnpm lint && pnpm typecheck/u);
});

const FAKE_GH = `#!/bin/sh
echo "$*" >> "$FAKE_LOG"
store="$FAKE_RELEASE/assets"
case "$1 $2" in
  "release view") [ -f "$FAKE_RELEASE/exists" ]; exit ;;
  "api "*)
    sha=\${2#*/commits/}
    [ -f "$FAKE_PULLS/\${sha%/pulls}" ] && cat "$FAKE_PULLS/\${sha%/pulls}"
    exit 0 ;;
  "release download")
    while [ $# -gt 0 ]; do
      case $1 in --pattern) pattern=$2 ;; --dir) directory=$2 ;; esac
      shift
    done
    [ -f "$store/$pattern" ] && cp "$store/$pattern" "$directory/$pattern"
    exit ;;
  "release upload" | "release create")
    shift 3
    clobber=0
    for argument in "$@"; do [ "$argument" = --clobber ] && clobber=1; done
    for argument in "$@"; do
      [ -f "$argument" ] || continue
      name=$(basename "$argument")
      [ -f "$store/$name" ] && [ $clobber = 0 ] && { echo "asset exists" >&2; exit 1; }
      cp "$argument" "$store/$name"
    done ;;
esac
exit 0
`;

const RELEASE_VERSION = "0.1.0-canary.9";
const LOCAL_ASSETS = {
  [`maiaos-cli-${RELEASE_VERSION}.tgz`]: "cli",
  [`maiaos-node-${RELEASE_VERSION}.tgz`]: "node",
  ["maia-install.json"]: "lock",
  ["SHA256SUMS"]: "sums",
};
// The three references the build wrote; the release job adds the rest.
const BUILT_REFERENCES = Object.fromEntries(
  buildReferenceAssets({
    sha: "0".repeat(40),
    sources: { cliHelp: {}, configSchema: {}, sdkApi: {} },
    version: RELEASE_VERSION,
  }),
);
const REFERENCE_ASSETS = {
  ...BUILT_REFERENCES,
  [CHANGELOG_NAME]: "changelog",
  [DOCS_BUNDLE_NAME]: "bundle",
  [REFERENCE_INDEX_NAME]: "index",
};
// The web archive, its digest file and its digest list, as the build leaves them.
const WEB_ASSETS = {
  [`maia-web-${RELEASE_VERSION}.tgz`]: "web",
  ["maia-web.release.digest.json"]: "digest",
  ["maia-web.SHA256SUMS"]: "web sums",
};

/** @param {string} directory @param {Record<string, string>} files */
const writeFiles = (directory, files) => {
  mkdirSync(directory, { recursive: true });
  Object.entries(files).forEach(([name, content]) => {
    writeFileSync(join(directory, name), content);
  });
};

/**
 * Lays out a build's artifacts, the assets already published (none when the
 * release does not exist yet) and the fake `gh` that serves them.
 * @param {string} work @param {Record<string, string> | undefined} published
 */
const prepareRelease = (work, published) => {
  writeFiles(join(work, "artifacts"), LOCAL_ASSETS);
  writeFiles(join(work, "references"), REFERENCE_ASSETS);
  writeFiles(join(work, "web"), WEB_ASSETS);
  writeFiles(join(work, "release", "assets"), published ?? {});
  if (published !== undefined)
    writeFileSync(join(work, "release", "exists"), "");
  writeFiles(join(work, "bin"), {});
  writeFileSync(join(work, "bin", "gh"), FAKE_GH, { mode: 0o755 });
};

/** @param {string} work */
const readOutcome = (work) => {
  const assets = join(work, "release", "assets");
  return {
    kept: Object.fromEntries(
      readdirSync(assets).map((name) => [
        name,
        readFileSync(join(assets, name), "utf8"),
      ]),
    ),
    log: readFileSync(join(work, "log"), "utf8").split("\n"),
  };
};

/** @param {string} work */
const releaseStepEnvironment = (work) => ({
  ["ARTIFACTS"]: join(work, "artifacts"),
  ["FAKE_LOG"]: join(work, "log"),
  ["FAKE_RELEASE"]: join(work, "release"),
  ["GITHUB_REPOSITORY"]: "vllnt/maia",
  ["PATH"]: `${join(work, "bin")}:/usr/bin:/bin`,
  ["REFERENCES"]: join(work, "references"),
  ["RELEASE_SHA"]: "0".repeat(40),
  ["VERSION"]: RELEASE_VERSION,
  ["WEB"]: join(work, "web"),
});

/**
 * Runs the release job's tag step against a fake `gh` that keeps the
 * published assets in a folder.
 * @param {{ published?: Record<string, string> }} input
 */
const runReleaseStep = (input) => {
  const work = mkdtempSync(join(tmpdir(), "maia-release-step-"));
  try {
    const step = stepsOf("release").find(
      (found) => found.name === "Create the GitHub pre-release",
    );
    assert.equal(typeof step?.run, "string");
    prepareRelease(work, input.published);
    const result = spawnSync("sh", ["-c", String(step?.run)], {
      encoding: "utf8",
      env: releaseStepEnvironment(work),
    });
    return {
      ...readOutcome(work),
      status: result.status,
      stderr: result.stderr,
    };
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
};

const webReleaseScript = fileURLToPath(
  new URL("web-release.mjs", import.meta.url),
);

/**
 * Lays out a scratch checkout with a small built standalone folder and the
 * Node package's `dist/bin` folder, and returns its paths and the step
 * environment.
 * @param {string} work
 */
const scratchCheckout = (work) => {
  const repo = join(work, "repo");
  const bin = join(repo, "services", "node", "dist", "bin");
  const standalone = join(repo, "apps", "web", ".next", "standalone");
  const artifacts = join(work, "artifacts");
  mkdirSync(join(standalone, "apps", "web", ".next", "static"), {
    recursive: true,
  });
  writeFileSync(join(standalone, "apps", "web", "server.js"), "server");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "maia-node.mjs"), "node");
  mkdirSync(artifacts);
  const environment = {
    ["ARTIFACTS"]: artifacts,
    ["PATH"]: process.env.PATH ?? "/usr/bin:/bin",
    ["VERSION"]: RELEASE_VERSION,
    ["WEB"]: join(work, "web"),
  };
  return { artifacts, bin, environment, repo };
};

/**
 * @typedef {{
 *   artifacts: string;
 *   bin: string;
 *   environment: NodeJS.ProcessEnv;
 *   repo: string;
 * }} Checkout
 */

/**
 * Runs the build step that matches `pattern` as written, with the repository
 * script at its real path.
 * @param {Checkout} checkout @param {RegExp} pattern
 */
const runBuildStep = (checkout, pattern) =>
  spawnSync(
    "sh",
    [
      "-e",
      "-c",
      String(stepRunning("build", pattern).run).replace(
        "scripts/release/web-release.mjs",
        webReleaseScript,
      ),
    ],
    { cwd: checkout.repo, encoding: "utf8", env: checkout.environment },
  );

/**
 * Packs the Node package from its `dist/bin` folder with the repository's
 * archive writer in place of pnpm.
 * @param {Checkout} checkout
 */
const packNodePackage = ({ artifacts, bin }) => {
  writeFileSync(
    join(artifacts, `maiaos-node-${RELEASE_VERSION}.tgz`),
    archiveOf([
      { mode: 0o755, path: "package/dist", type: "directory" },
      { mode: 0o755, path: "package/dist/bin", type: "directory" },
      {
        content: Buffer.from("{}"),
        mode: 0o644,
        path: "package/package.json",
        type: "file",
      },
      ...readdirSync(bin).map((name) => ({
        content: readFileSync(join(bin, name)),
        mode: 0o644,
        path: `package/dist/bin/${name}`,
        type: /** @type {const} */ ("file"),
      })),
    ]),
  );
};

/**
 * Runs the build job's web steps as written in a scratch checkout: the pack
 * step, the copy of the digest file into the Node package (skipped when
 * `copyDigest` is false), the Node package's pack and the verify step.
 * @param {{ copyDigest: boolean }} input
 */
const runWebSteps = ({ copyDigest }) => {
  const work = mkdtempSync(join(tmpdir(), "maia-web-steps-"));
  try {
    const checkout = scratchCheckout(work);
    const packed = runBuildStep(checkout, WEB_PACK);
    const copied = copyDigest
      ? runBuildStep(checkout, WEB_DIGEST_COPY)
      : undefined;
    packNodePackage(checkout);
    return { copied, packed, verified: runBuildStep(checkout, WEB_VERIFY) };
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
};

void test("packs the web app, hands its digest to the Node package, and verifies the pair", () => {
  const { copied, packed, verified } = runWebSteps({ copyDigest: true });
  assert.equal(packed.status, 0, packed.stderr);
  assert.equal(copied?.status, 0, copied?.stderr);
  assert.equal(verified.status, 0, verified.stderr);
});

void test("fails the build when the Node package lacks the web archive's digest", () => {
  const { packed, verified } = runWebSteps({ copyDigest: false });
  assert.equal(packed.status, 0, packed.stderr);
  assert.notEqual(verified.status, 0);
  assert.match(
    verified.stderr,
    /The Node package holds no dist\/bin\/maia-web\.release\.digest\.json\./u,
  );
});

void test("attaches only the missing assets to an existing release and replaces none", () => {
  const published = {
    [`maiaos-cli-${RELEASE_VERSION}.tgz`]: "cli",
    ["SHA256SUMS"]: "sums",
  };
  const result = runReleaseStep({ published });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    Object.keys(result.kept).sort(),
    [
      "SHA256SUMS",
      "maia-install.json",
      `maiaos-cli-${RELEASE_VERSION}.tgz`,
      `maiaos-node-${RELEASE_VERSION}.tgz`,
      ...Object.keys(REFERENCE_ASSETS),
      ...Object.keys(WEB_ASSETS),
    ].sort(),
  );
  assert.equal(
    result.log.some((line) => line.includes("--clobber")),
    false,
  );
  assert.ok(result.log.some((line) => line.startsWith("release edit")));
});

void test("refuses to replace a published asset whose bytes differ, and uploads nothing", () => {
  const published = { [`maiaos-cli-${RELEASE_VERSION}.tgz`]: "other bytes" };
  const result = runReleaseStep({ published });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /differs/u);
  assert.deepEqual(result.kept, published);
  assert.equal(
    result.log.some((line) => /^release (upload|edit)/u.test(line)),
    false,
  );
});

void test("creates the release with every asset when none exists", () => {
  const result = runReleaseStep({});
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.log.some((line) => line.startsWith("release create")));
  assert.deepEqual(result.kept, {
    ...LOCAL_ASSETS,
    ...REFERENCE_ASSETS,
    ...WEB_ASSETS,
  });
});

void test("refuses to replace a published reference whose bytes differ", () => {
  const published = { [REFERENCE_INDEX_NAME]: "other bytes" };
  const result = runReleaseStep({ published });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /differs/u);
  assert.deepEqual(result.kept, published);
});

void test("refuses to replace a published web archive whose bytes differ", () => {
  const published = { [`maia-web-${RELEASE_VERSION}.tgz`]: "other bytes" };
  const result = runReleaseStep({ published });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /differs/u);
  assert.deepEqual(result.kept, published);
  assert.equal(
    result.log.some((line) => /^release (upload|edit)/u.test(line)),
    false,
  );
});

void test("checks the web archive against both digests before the release is created", () => {
  const names = stepsOf("release").map((step) => step.name);
  const download = names.indexOf("Download the web archive");
  const check = names.indexOf(
    "Check the web archive against its digests and the Node package",
  );
  const create = names.indexOf("Create the GitHub pre-release");
  assert.ok(download >= 0 && download < check && check < create);
  const run = String(stepsOf("release")[check]?.run);
  assert.match(run, /sha256sum --check --strict maia-web\.SHA256SUMS/u);
  assert.match(run, /web-release\.mjs verify /u);
});

void test("checks that a second run writes the same references before they ship", () => {
  const first = stepIndex(
    "build",
    /reference-assets\.mjs [^\n]*--sha "\$RELEASE_SHA"/u,
  );
  const again = stepIndex("build", /diff -r "\$REFERENCES" "\$again"/u);
  assert.ok(first < again);
  const names = stepsOf("build").map((step) => step.name);
  assert.ok(
    names.indexOf("Check that the references are reproducible") <
      names.indexOf("Upload the references"),
  );
});

void test("writes the references after the lifecycle and ships them as a separate artifact", () => {
  assert.ok(
    stepIndex("build", /installed-lifecycle\.mjs [^\n]*--lifecycle/u) <
      stepIndex("build", /reference-assets\.mjs [^\n]*--sha "\$RELEASE_SHA"/u),
  );
  const uploads = stepsOf("build").filter((step) =>
    String(step.uses).startsWith("actions/upload-artifact@"),
  );
  assert.deepEqual(
    uploads.map((step) => requireRecord(step.with).name).sort(),
    [
      "npm-${{ needs.plan.outputs.version }}",
      "reference-${{ needs.plan.outputs.version }}",
      "web-${{ needs.plan.outputs.version }}",
    ],
  );
  const downloads = stepsOf("release").filter((step) =>
    String(step.uses).startsWith("actions/download-artifact@"),
  );
  assert.deepEqual(
    downloads.map((step) => requireRecord(step.with).name).sort(),
    [
      "npm-${{ needs.plan.outputs.version }}",
      "reference-${{ needs.plan.outputs.version }}",
      "web-${{ needs.plan.outputs.version }}",
    ],
  );
});

void test("notifies nobody and holds no extra authority for the references", () => {
  const uncommented = source.replaceAll(/^\s*#.*$/gmu, "");
  assert.doesNotMatch(
    uncommented,
    /repository_dispatch|DISPATCH|secrets\.(?!MAIA_GEN_DENYLIST\b|NPM_TOKEN\b)/u,
  );
  assert.equal(workflowJob("build").permissions, undefined);
  assert.deepEqual(workflowJob("release").permissions, releasePermissions);
});

const CHANGELOG_STEP = "Write the changelog entry and tag the release commit";
const changelogScript = fileURLToPath(
  new URL("changelog.mjs", import.meta.url),
);
const mainChangelog = readFileSync(`${repositoryRoot}/CHANGELOG.md`, "utf8");

void test("tags the release commit before it creates the release and pushes only that tag", () => {
  const names = stepsOf("release").map((step) => step.name);
  const checkout = requireRecord(stepsOf("release")[0]?.with);
  assert.equal(checkout.ref, "${{ env.RELEASE_SHA }}");
  assert.equal(checkout["fetch-depth"], 0);
  assert.equal(checkout["persist-credentials"], true);
  assert.ok(
    names.indexOf(CHANGELOG_STEP) <
      names.indexOf("Create the GitHub pre-release"),
  );
  const commands = commandsOf("release").join("\n");
  assert.deepEqual(commands.match(/git push [^\n]*/gu), [
    'git push origin "refs/tags/$tag"',
  ]);
  assert.doesNotMatch(commands, /--target/u);
  assert.equal(commands.match(/--verify-tag/gu)?.length, 2);
});

/** @param {string} cwd @param {string[]} arguments_ */
const git = (cwd, arguments_) =>
  runIsolatedGit({ arguments: arguments_, cwd }).trim();

/** @param {string} repo @param {string} tag */
const changelogAt = (repo, tag) =>
  runIsolatedGit({ arguments: ["show", `${tag}:CHANGELOG.md`], cwd: repo });

/** @param {string} repo @param {string} sha the committer date, in UTC */
const commitDate = (repo, sha) =>
  runIsolatedGit({
    arguments: [
      "show",
      "--no-patch",
      "--date=format-local:%Y-%m-%d",
      "--format=%cd",
      sha,
    ],
    cwd: repo,
    environment: { ["TZ"]: "UTC" },
  }).trim();

/**
 * A repository with a bare remote and the fake `gh`, as the release job finds
 * them.
 * @param {string} work
 */
const releaseRepository = (work) => {
  const repo = join(work, "repo");
  mkdirSync(repo);
  runIsolatedGit({
    arguments: ["init", "--bare", "--quiet", join(work, "remote.git")],
    cwd: work,
  });
  initializeFixtureRepository(repo);
  git(repo, ["remote", "add", "origin", join(work, "remote.git")]);
  writeFiles(join(work, "bin"), {});
  writeFileSync(join(work, "bin", "gh"), FAKE_GH, { mode: 0o755 });
  mkdirSync(join(work, "pulls"));
  return repo;
};

/**
 * Commits a change as a squash merge does. With a number, the fake `gh`
 * reports a pull request for the commit.
 * @param {string} work
 * @param {{ files?: Record<string, string>; number?: number; title: string }} change
 */
const merge = (work, { files = {}, number, title }) => {
  const repo = join(work, "repo");
  writeFiles(repo, { ...files, ["note.txt"]: title });
  git(repo, ["add", "--all"]);
  const suffix = number === undefined ? "" : ` (#${String(number)})`;
  git(repo, ["commit", "--quiet", "--message", `${title}${suffix}`]);
  const sha = git(repo, ["rev-parse", "HEAD"]);
  if (number !== undefined) {
    const pull = JSON.stringify({ number, title });
    writeFileSync(join(work, "pulls", sha), `${pull}\n`);
  }
  return sha;
};

/**
 * Runs the changelog step on a detached checkout of `sha`, as the release job
 * does, then returns to the branch.
 * @param {string} work @param {string} sha @param {string} version
 */
const runChangelogStep = (work, sha, version) => {
  const repo = join(work, "repo");
  const branch = git(repo, ["symbolic-ref", "--short", "HEAD"]);
  const step = stepsOf("release").find(
    (found) => found.name === CHANGELOG_STEP,
  );
  assert.equal(typeof step?.run, "string");
  const script = String(step?.run).replaceAll(
    "scripts/release/changelog.mjs",
    changelogScript,
  );
  git(repo, ["checkout", "--quiet", "--detach", sha]);
  const result = spawnSync("bash", ["-e", "-c", script], {
    cwd: repo,
    encoding: "utf8",
    env: isolatedGitFixtureEnvironment({
      ["FAKE_LOG"]: join(work, "log"),
      ["FAKE_PULLS"]: join(work, "pulls"),
      ["GITHUB_REPOSITORY"]: "vllnt/maia",
      ["PATH"]: `${join(work, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin`,
      ["RELEASE_SHA"]: sha,
      ["RUNNER_TEMP"]: work,
      ["VERSION"]: version,
    }),
  });
  git(repo, ["checkout", "--quiet", branch]);
  return result;
};

/** @param {string} work the `gh api` calls the step made */
const pullLookups = (work) =>
  readFileSync(join(work, "log"), "utf8")
    .split("\n")
    .filter((line) => line.startsWith("api "));

/** @param {(work: string) => void} body */
const withWork = (body) => {
  const work = mkdtempSync(join(tmpdir(), "maia-changelog-step-"));
  try {
    body(work);
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
};

const FIRST_PULL = { number: 10, title: "feat(node): add a" };
const SECOND_PULL = { number: 11, title: "fix(sdk): fix b" };
const FIRST_PULLS = [FIRST_PULL, SECOND_PULL];

/**
 * An earlier canary tag from before the changelog, then two merged pull
 * requests and one direct commit; the step runs for the next canary.
 * @param {string} work
 */
const firstCanary = (work) => {
  const repo = releaseRepository(work);
  merge(work, { number: 1, title: "chore: start" });
  git(repo, ["tag", "v0.1.0-canary.64"]);
  const files = { ["CHANGELOG.md"]: mainChangelog };
  merge(work, { files, ...FIRST_PULL });
  merge(work, { title: "docs: direct commit" });
  const sha = merge(work, SECOND_PULL);
  return { repo, result: runChangelogStep(work, sha, "0.1.0-canary.65"), sha };
};

void test("writes the entry on the commit it releases, tags that commit and pushes the tag alone", () => {
  withWork((work) => {
    const { repo, result, sha } = firstCanary(work);
    assert.equal(result.status, 0, result.stderr);
    const tag = "v0.1.0-canary.65";
    assert.equal(git(repo, ["rev-parse", `${tag}^`]), sha);
    assert.equal(git(repo, ["diff", "--name-only", sha, tag]), "CHANGELOG.md");
    assert.equal(
      git(repo, ["log", "-1", "--format=%s", tag]),
      `chore(release): ${tag}`,
    );
    assert.equal(
      git(join(work, "remote.git"), ["for-each-ref", "--format=%(refname)"]),
      `refs/tags/${tag}`,
    );
    const text = changelogAt(repo, tag);
    assert.deepEqual(checkChangelog(text, { newest: "0.1.0-canary.65" }), []);
    assert.equal(
      text,
      renderChangelog({
        changelog: mainChangelog,
        date: commitDate(repo, sha),
        previous: "v0.1.0-canary.64",
        pulls: FIRST_PULLS,
        version: "0.1.0-canary.65",
      }),
    );
    assert.equal(pullLookups(work).length, 3);
  });
});

void test("builds the next entry on the previous tag's changelog and keeps the older entry", () => {
  withWork((work) => {
    const { repo } = firstCanary(work);
    const pull = { number: 12, title: "feat(cli): add c" };
    const sha = merge(work, pull);
    const result = runChangelogStep(work, sha, "0.1.0-canary.66");
    assert.equal(result.status, 0, result.stderr);
    const text = changelogAt(repo, "v0.1.0-canary.66");
    assert.deepEqual(checkChangelog(text, { newest: "0.1.0-canary.66" }), []);
    assert.equal(
      text,
      renderChangelog({
        changelog: changelogAt(repo, "v0.1.0-canary.65"),
        date: commitDate(repo, sha),
        previous: "v0.1.0-canary.65",
        pulls: [pull],
        version: "0.1.0-canary.66",
      }),
    );
    assert.match(text, /- add a \(#10\)/u);
  });
});

void test("a rerun for the same version keeps the tag it made and asks for no pull requests", () => {
  withWork((work) => {
    const { repo, sha } = firstCanary(work);
    const before = git(repo, ["rev-parse", "v0.1.0-canary.65"]);
    const again = runChangelogStep(work, sha, "0.1.0-canary.65");
    assert.equal(again.status, 0, again.stderr);
    assert.equal(git(repo, ["rev-parse", "v0.1.0-canary.65"]), before);
    assert.equal(pullLookups(work).length, 3);
  });
});

/**
 * Three merged commits and no canary tag; `other` is the second.
 * @param {string} work
 */
const untaggedRepository = (work) => {
  const repo = releaseRepository(work);
  merge(work, { number: 1, title: "chore: start" });
  const files = { ["CHANGELOG.md"]: mainChangelog };
  const other = merge(work, { files, number: 2, title: "feat: a" });
  const sha = merge(work, { number: 3, title: "fix: b" });
  return { other, repo, sha };
};

/**
 * Runs the step and expects a refusal that names `reason`, with nothing
 * pushed.
 * @param {string} work
 * @param {{ reason: RegExp; sha: string; version: string }} refusal
 */
const assertRefused = (work, { reason, sha, version }) => {
  const result = runChangelogStep(work, sha, version);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, reason);
  assert.equal(
    git(join(work, "remote.git"), ["for-each-ref", "--format=%(refname)"]),
    "",
  );
};

void test("refuses a version that is not a canary and a canary with no earlier tag", () => {
  withWork((work) => {
    const { sha } = untaggedRepository(work);
    assertRefused(work, {
      reason: /canary builds only/u,
      sha,
      version: "0.1.0",
    });
    assertRefused(work, {
      reason: /no earlier canary tag/u,
      sha,
      version: "0.1.0-canary.2",
    });
  });
});

void test("refuses a rerun whose tag is on another commit or holds no entry for its version", () => {
  withWork((work) => {
    const { other, repo, sha } = untaggedRepository(work);
    git(repo, ["tag", "v0.1.0-canary.2", other]);
    assertRefused(work, {
      reason: /Refusing v0\.1\.0-canary\.2: it does not sit/u,
      sha,
      version: "0.1.0-canary.2",
    });
    const commitTree = ["commit-tree", `${sha}^{tree}`, "-p", sha, "-m", "x"];
    git(repo, ["tag", "v0.1.0-canary.3", git(repo, commitTree)]);
    assertRefused(work, {
      reason: /tagged\.md:\d+:/u,
      sha,
      version: "0.1.0-canary.3",
    });
  });
});

const DOCS_STEP =
  "Build the docs bundle twice and check every asset against the index";
const documentationBundleScript = fileURLToPath(
  new URL("documentation-bundle.mjs", import.meta.url),
);

void test("builds the docs bundle twice and checks every asset before the release is created", () => {
  const steps = stepsOf("release");
  const names = steps.map((step) => step.name);
  assert.ok(names.indexOf(CHANGELOG_STEP) < names.indexOf(DOCS_STEP));
  assert.ok(
    names.indexOf(DOCS_STEP) < names.indexOf("Create the GitHub pre-release"),
  );
  const step = steps[names.indexOf(DOCS_STEP)];
  assert.equal(step?.if, undefined);
  assert.equal(step?.["continue-on-error"], undefined);
  const lines = String(step?.run).split("\n");
  const at = (/** @type {RegExp} */ pattern) =>
    lines.findIndex((line) => pattern.test(line));
  const lastWrite = lines.findLastIndex((line) =>
    line.includes("documentation-bundle.mjs write "),
  );
  assert.equal(
    lines.filter((line) => line.includes("documentation-bundle.mjs write "))
      .length,
    2,
  );
  assert.ok(at(/documentation-bundle\.mjs write /u) < lastWrite);
  assert.ok(lastWrite < at(/^diff -r "\$REFERENCES" "\$again"$/u));
  assert.ok(
    at(/^diff -r /u) <
      at(
        /documentation-bundle\.mjs check .*--sha "\$RELEASE_SHA" --version "\$VERSION"/u,
      ),
  );
});

// A `node` that changes the second bundle by one byte, as a build that is not
// reproducible would.
const NODE_SHIM = `#!/bin/sh
"$REAL_NODE" "$@" || exit
case "$*" in
  *release-assets-again*) printf x >> "$RUNNER_TEMP/release-assets-again/${DOCS_BUNDLE_NAME}" ;;
esac
`;

/**
 * A checkout whose tag holds docs and a changelog, and the references the
 * build wrote, as the release job has them.
 * @param {string} work
 */
const taggedCheckout = (work) => {
  const repo = join(work, "repo");
  mkdirSync(repo);
  initializeFixtureRepository(repo);
  writeFiles(repo, { [CHANGELOG_NAME]: "tagged changelog\n" });
  writeFiles(join(repo, "docs"), { ["index.mdx"]: "tagged index\n" });
  git(repo, ["add", "--all"]);
  git(repo, ["commit", "--quiet", "--message", "chore(release): tag"]);
  git(repo, ["tag", `v${RELEASE_VERSION}`]);
  writeFiles(join(work, "references"), BUILT_REFERENCES);
  return { references: join(work, "references"), repo };
};

/** The commands of the docs bundle step, aimed at this checkout's script. */
const documentationStepScript = () => {
  const step = stepsOf("release").find((found) => found.name === DOCS_STEP);
  assert.equal(typeof step?.run, "string");
  return String(step?.run).replaceAll(
    "scripts/release/documentation-bundle.mjs",
    documentationBundleScript,
  );
};

/**
 * Runs the docs bundle step in a checkout whose tag holds docs and a
 * changelog, with the references the build wrote.
 * @param {{ drop?: string; shim?: boolean }} input
 */
const runDocumentationStep = ({ drop, shim = false }) => {
  const work = mkdtempSync(join(tmpdir(), "maia-docs-step-"));
  try {
    const { references, repo } = taggedCheckout(work);
    if (drop !== undefined) rmSync(join(references, drop));
    mkdirSync(join(work, "bin"));
    if (shim)
      writeFileSync(join(work, "bin", "node"), NODE_SHIM, { mode: 0o755 });
    const result = spawnSync("bash", ["-e", "-c", documentationStepScript()], {
      cwd: repo,
      encoding: "utf8",
      env: isolatedGitFixtureEnvironment({
        ["PATH"]: `${join(work, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin`,
        ["REAL_NODE"]: process.execPath,
        ["REFERENCES"]: references,
        ["RELEASE_SHA"]: "0".repeat(40),
        ["RUNNER_TEMP"]: work,
        ["VERSION"]: RELEASE_VERSION,
      }),
    });
    return {
      files: readdirSync(references).sort(),
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
    };
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
};

void test("the docs bundle step leaves the five assets and their index beside the references", () => {
  const result = runDocumentationStep({});
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.files, Object.keys(REFERENCE_ASSETS).sort());
});

void test("a missing reference asset fails the docs bundle step, naming it", () => {
  const result = runDocumentationStep({ drop: "sdk-api.json" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /sdk-api\.json is missing/u);
});

void test("a byte difference between the two bundles fails the docs bundle step", () => {
  const result = runDocumentationStep({ shim: true });
  assert.notEqual(result.status, 0);
  assert.match(
    `${result.stdout}${result.stderr}`,
    /docs-bundle\.tar[^\n]* differ/u,
  );
});
