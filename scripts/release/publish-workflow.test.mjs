import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  existsSync,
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
import { fileURLToPath, pathToFileURL, URL } from "node:url";

import { parse } from "yaml";

import { isolatedGitFixtureEnvironment } from "../lib/git-fixture-environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import {
  checkChangelog,
  releaseNotes,
  renderChangelog,
} from "./notes/changelog.mjs";
import {
  buildReferenceAssets,
  CHANGELOG_NAME,
  DOCS_BUNDLE_NAME,
  REFERENCE_INDEX_NAME,
} from "./notes/reference-assets.mjs";
import {
  minimumNpm,
  publishBudgetMilliseconds,
  servedBudgetMilliseconds,
} from "./publish/publish-npm.mjs";
import { mayPublish } from "./publish/release-plan.mjs";
import { archiveOf } from "./publish/web-release.mjs";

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
/** The GitHub-hosted runner every Linux job runs on. */
const hosted = "ubuntu-latest";
// The one install a job that writes to npm may run: npm itself, pinned, with
// no lifecycle script of the package or of what it carries.
/** Runs right after every setup-node step (ci-workflow.test.mjs requires it). */
const NODE_WRITE_ACCESS =
  'n="$(realpath "$(type -P node)")" && [[ $n == "${RUNNER_TOOL_CACHE:?}"/?*/bin/node ]] && chmod -R go-w "${n%/bin/node}"';
const PINNED_NPM = `npm install --global --ignore-scripts npm@${minimumNpm.join(".")}`;
// The digest list a job downloaded must be the one the build job reported.
const LIST_CHECK =
  "printf '%s  SHA256SUMS\\n' \"$DIGESTS\" | sha256sum --check --strict";
const FILE_CHECK = "sha256sum --check --strict SHA256SUMS";
/** The macOS app's release file: a download page looks for this exact name. */
const DMG_NAME = "maia-nightly-macos-arm64.dmg";
// The one build of every public package and the web app: one turbo task graph
// whose hashes describe what ships, with the cache off in both directions.
const BUILD =
  /^pnpm exec turbo run build --cache=local:,remote: --filter=@maiaos\/node\.\.\. --filter=@maiaos\/client-core\.\.\. --filter=@maiaos\/cli\.\.\. --filter=@maiaos\/web$/u;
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
  // The macOS app is the one thing named Nightly: its own app, beside a
  // later Stable one, attached to the canary release.
  assert.doesNotMatch(
    source
      .replaceAll(/^\s*#.*$/gmu, "")
      .replaceAll(DMG_NAME, "")
      .replaceAll("build:nightly", "")
      .replaceAll("Build the Nightly app", ""),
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

/**
 * The plan's same-repository check, repeated by each job that runs the
 * release commit's code with a token that can write main's cache.
 */
const SAME_REPOSITORY =
  "(github.event_name == 'workflow_dispatch' || github.event.workflow_run.head_repository.full_name == github.repository)";

const JOB_ORDER = [
  "plan",
  "linux-host",
  "darwin-host",
  "build",
  "test-linux",
  "publish",
  "verify",
  "release",
  "latest",
  "desktop",
  "desktop-release",
];

void test("builds once, tests the tarballs, then publishes those bytes", () => {
  assert.deepEqual(Object.keys(requireRecord(workflow.jobs)), JOB_ORDER);
  assert.ok(
    stepIndex("build", BUILD) <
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

void test("compiles the Linux process host from the release commit", () => {
  const job = workflowJob("linux-host");
  assert.equal(job["runs-on"], hosted);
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

void test("compiles the macOS process host on a hosted macOS runner", () => {
  const job = workflowJob("darwin-host");
  assert.equal(job["runs-on"], "macos-latest");
  assert.equal(job.needs, "plan");
  assert.equal(job.if, "needs.plan.outputs.publish == 'true'");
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
    "services/node/dist/bin/maia-process-host-darwin-arm64\nservices/node/dist/bin/maia-process-host-darwin-arm64.build.json\nservices/node/dist/bin/maia-screen-darwin-arm64\n",
  );
});

void test("packs a terminal screen sidecar for each process host's target beside the Node bundle", () => {
  const sidecar = "node services/node/scripts/build-screen-sidecar.mjs";
  const darwin = stepRunning("darwin-host", /build-screen-sidecar/u);
  assert.equal(darwin.run, sidecar);
  assert.ok(
    stepPosition("darwin-host", darwin) <
      stepPosition("darwin-host", stepUsing("darwin-host", "upload-artifact")),
  );
  const build = stepIndex("build", BUILD);
  const pack = stepIndex("build", NODE_PACK);
  [
    sidecar,
    "install -m 755 .artifacts/darwin-process-host/maia-screen-darwin-arm64 services/node/dist/bin/",
  ].forEach((command) => {
    const index = commandsOf("build").indexOf(command);
    assert.ok(build < index && index < pack, command);
  });
});

void test("compiles native code through the package's build scripts, never a bare cargo or make step", () => {
  // The jobs check out the release commit in the default branch's context;
  // code scanning reads a bare cargo or make step there as cache poisoning
  // (actions/cache-poisoning/poisonable-step).
  Object.keys(requireRecord(workflow.jobs)).forEach((job) => {
    commandsOf(job).forEach((run) => {
      assert.doesNotMatch(run, /^\s*(?:cargo|make)\b/mu, `${job}: ${run}`);
    });
  });
});

void test("builds the tarballs with both process hosts", () => {
  const job = workflowJob("build");
  assert.equal(job["runs-on"], hosted);
  assert.equal(
    job.if,
    `!cancelled() && needs.plan.outputs.publish == 'true' && needs.linux-host.result == 'success' && needs.darwin-host.result == 'success' && ${SAME_REPOSITORY}`,
  );
  const darwin = stepsOf("build").find(
    ({ with: inputs }) =>
      requireRecord(inputs ?? {}).name === "darwin-process-host",
  );
  assert.ok(darwin);
  assert.equal(darwin.if, undefined);
  assert.deepEqual(darwin.with, {
    name: "darwin-process-host",
    path: ".artifacts/darwin-process-host",
  });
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
  const compile = stepRunning("build", BUILD);
  assert.ok(stepPosition("build", download) < stepPosition("build", compile));
  assert.deepEqual(compile.env, {
    ["MAIA_NODE_PREBUILT_DARWIN_PROCESS_HOST"]:
      "${{ github.workspace }}/.artifacts/darwin-process-host/maia-process-host-darwin-arm64",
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
  assert.equal(job["runs-on"], hosted);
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
    requireRecord(stepRunning("build", BUILD).env)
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

const WEB_PACK =
  /^node scripts\/release\/publish\/web-release\.mjs pack --standalone apps\/web\/\.next\/standalone --version "\$VERSION" --directory "\$WEB"$/u;
const WEB_DIGEST_COPY =
  /^cp "\$WEB\/maia-web\.release\.digest\.json" services\/node\/dist\/bin\/$/u;
const NODE_PACK =
  /pnpm --dir "\$DIRECTORY" pack --pack-destination "\$ARTIFACTS"/u;
const WEB_VERIFY =
  /^node scripts\/release\/publish\/web-release\.mjs verify --directory "\$WEB" --node-tarball "\$ARTIFACTS\/maiaos-node-\$VERSION\.tgz" --version "\$VERSION"$/u;
const WEB_SUMS =
  /^\(cd "\$WEB" && sha256sum -- "maia-web-\$VERSION\.tgz" maia-web\.release\.digest\.json > maia-web\.SHA256SUMS\)$/u;

void test("builds the web app, packs it, and puts its digest in the Node package before that package is packed", () => {
  const order = [
    stepIndex("build", BUILD),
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
    stepIndex("build", BUILD) <
      stepIndex("build", /npm-packages\.mjs prepare --version/u),
    "pnpm refuses to run scripts once the manifests change",
  );
  assert.ok(
    stepIndex("build", WEB_VERIFY) <
      stepIndex("build", /installed-lifecycle\.mjs [^\n]*--lifecycle/u),
  );
});

void test("builds every public package and the web app in one turbo run with the cache off", () => {
  // `--cache=local:,remote:` neither reads nor writes: a release takes no
  // bytes from a cache that another workflow could have written.
  assert.equal(
    stepsOf("build").filter(({ run }) => /\bturbo\b/u.test(String(run))).length,
    1,
  );
  assert.doesNotMatch(commandsOf("build").join("\n"), /pnpm --filter/u);
});

void test("fixes the web build identifier to the release commit and lets no web step be skipped", () => {
  assert.equal(
    requireRecord(stepRunning("build", BUILD).env).MAIA_SOURCE_REVISION,
    "${{ env.RELEASE_SHA }}",
  );
  [BUILD, WEB_PACK, WEB_DIGEST_COPY, WEB_VERIFY, WEB_SUMS].forEach(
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
  ["test-linux", "publish", "verify"].forEach((job) => {
    assert.match(
      commandsOf(job).join("\n"),
      /sha256sum --check --strict SHA256SUMS/u,
    );
    assert.doesNotMatch(commandsOf(job).join("\n"), /maia-web/u, job);
  });
});

void test("bounds every step of the publish and the wait so the setup and the script's budget fit the job", () => {
  /** @type {ReadonlyArray<readonly [string, RegExp, number]>} */
  const budgets = [
    ["publish", /publish-npm\.mjs publish/u, publishBudgetMilliseconds],
    ["verify", /publish-npm\.mjs served/u, servedBudgetMilliseconds],
  ];
  budgets.forEach(([job, command, budget]) => {
    const minutes = stepsOf(job).map((step) => Number(step["timeout-minutes"]));
    assert.ok(
      minutes.every((value) => value > 0),
      `every step of ${job} has a timeout`,
    );
    const total = minutes.reduce((sum, value) => sum + value, 0);
    assert.ok(total <= Number(workflowJob(job)["timeout-minutes"]), job);
    const script = Number(stepRunning(job, command)["timeout-minutes"]);
    assert.ok(script * 60_000 >= budget + 60_000, job);
  });
  // The hosted job is the one that uses the plan's included minutes: it stays
  // short even when every step runs to its limit.
  assert.ok(Number(workflowJob("publish")["timeout-minutes"]) <= 20);
});

void test("waits until npm serves the release, installs it, then tags it", () => {
  [
    ["verify", ["plan", "build", "publish"]],
    ["release", ["plan", "verify"]],
  ].forEach(([name, needs]) => {
    assert.deepEqual(workflowJob(String(name)).needs, needs);
  });
  assert.match(
    commandsOf("verify").join("\n"),
    /installed-lifecycle\.mjs --version "\$VERSION"$/u,
  );
  assert.ok(
    stepIndex("verify", /publish-npm\.mjs served/u) <
      stepIndex("verify", /installed-lifecycle\.mjs/u),
    "the install waits until npm serves the release",
  );
});

void test("waits and installs in one job, so a publish waits for one runner and not two", () => {
  const jobs = Object.keys(requireRecord(workflow.jobs));
  assert.ok(!jobs.includes("served"), "the wait has no job of its own");
  // No `needs:` or condition names the job that no longer exists.
  assert.doesNotMatch(source, /needs\.served\b|\bserved\]|\[served\b/u);
  jobs.forEach((name) => {
    assert.ok(
      [workflowJob(name).needs ?? []]
        .flat()
        .every((needed) => jobs.includes(String(needed))),
      `${name} needs jobs that exist`,
    );
  });
  // The tarball test keeps a fresh runner of its own, on purpose.
  assert.ok(jobs.includes("test-linux"));
  assert.ok(![workflowJob("verify").needs].flat().includes("test-linux"));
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
 * @param {Readonly<{ dryRun?: boolean; ref: string }>} run
 */
const mutatingJobsRunning = ({ dryRun, ref }) => {
  const context = {
    ["github.ref"]: ref,
    ["inputs.dry-run"]: dryRun,
    ["needs.plan.outputs.release"]: String(
      mayPublish({ dryRun: dryRun === true, ref }),
    ),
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
const nothing = { latest: false, publish: false, release: false };
const mainRef = "refs/heads/main";
const branchRef = "refs/heads/feat/my-change";
/** The runs the mutating-job rule covers, with the jobs each one runs. */
const mutatingRuns = /** @type {const} */ ([
  ["a green push to main", { ref: mainRef }, everything],
  ["a dispatch from main", { dryRun: false, ref: mainRef }, everything],
  ["a dry run from main", { dryRun: true, ref: mainRef }, nothing],
  ["a dispatch from a branch", { dryRun: false, ref: branchRef }, nothing],
  ["a dry run from a branch", { dryRun: true, ref: branchRef }, nothing],
]);

void test("publishes and moves latest for every real run of main, and for nothing else", () => {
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
    };
    ["publish", "release", "latest", "desktop-release"].forEach((name) => {
      assert.equal(
        holds(workflowJob(name).if, afterEverything),
        runs,
        `${name} for ${ref} with dry-run ${String(dryRun)}`,
      );
    });
  });
});

const releasable = {
  ["github.ref"]: "refs/heads/main",
  ["inputs.dry-run"]: false,
  ["needs.plan.outputs.release"]: "true",
};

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
          ...releasable,
          [`needs.${String(job)}.result`]: "failure",
        }),
        false,
        `${name} after a failed ${String(job)}`,
      );
    });
  });
});

void test("moves canary, then latest, only after the release is recorded, then checks both name one version of every package", () => {
  const job = workflowJob("latest");
  assert.deepEqual(job.needs, ["plan", "release"]);
  assert.deepEqual(workflowJob("release").needs, ["plan", "verify"]);
  assert.doesNotMatch(String(job.if), /vars\./u);
  assert.deepEqual(commandsOf("latest"), [
    PINNED_NPM,
    'node scripts/release/publish/publish-npm.mjs canary --version "$VERSION"',
    'node scripts/release/publish/publish-npm.mjs latest --version "$VERSION"',
    "node scripts/release/publish/publish-npm.mjs aligned",
  ]);
  assert.equal(
    stepRunning("latest", /publish-npm\.mjs aligned/u),
    stepsOf("latest").at(-1),
  );
});

void test("never names canary while publishing or waiting, so an install from canary never mixes two releases", () => {
  // The publish writes under the staging tag (publish-npm.mjs), the wait reads
  // bytes alone, and canary moves in one job that needs the recorded release,
  // which needs the install from npm, which needs the wait.
  assert.doesNotMatch(source, /--tag[\s=]+canary|dist-tag add[^\n]*canary/u);
  const moves = Object.keys(requireRecord(workflow.jobs)).filter((name) =>
    commandsOf(name).some((run) => /publish-npm\.mjs canary\b/u.test(run)),
  );
  assert.deepEqual(moves, ["latest"]);
  assert.deepEqual(workflowJob("verify").needs, ["plan", "build", "publish"]);
  assert.ok(
    stepIndex("verify", /publish-npm\.mjs served/u) <
      stepIndex("verify", /installed-lifecycle\.mjs --version/u),
  );
  assert.ok(
    stepIndex("latest", /publish-npm\.mjs canary/u) <
      stepIndex("latest", /publish-npm\.mjs latest/u),
    "latest follows canary",
  );
  // When the wait or the install fails or times out, the release job is
  // skipped, so the job that moves canary never runs: canary keeps the
  // previous release for every package.
  ["failure", "cancelled", "skipped"].forEach((result) => {
    const afterVerify = { ...releasable, ["needs.verify.result"]: result };
    assert.equal(holds(workflowJob("release").if, afterVerify), false, result);
    assert.equal(
      holds(workflowJob("latest").if, {
        ...afterVerify,
        ["needs.release.result"]: "skipped",
      }),
      false,
      result,
    );
  });
});

void test("runs every job on a GitHub-hosted runner", () => {
  // npm offers trusted publishing to GitHub-hosted runners alone (D-276).
  assert.deepEqual(
    Object.keys(requireRecord(workflow.jobs))
      .filter((name) => workflowJob(name)["runs-on"] !== hosted)
      .map((name) => [name, workflowJob(name)["runs-on"]]),
    [
      ["darwin-host", "macos-latest"],
      ["desktop", "macos-latest"],
    ],
  );
});

/**
 * Why the job that waits for npm and installs the release may not run: it
 * reads the public registry and runs the packages' third-party code, so it
 * holds no token, no id-token, no environment and no secret, in whatever
 * spelling.
 * @param {Record<string, unknown>} job
 */
const verifyJobProblems = (job) =>
  /** @type {ReadonlyArray<readonly [string, boolean]>} */ ([
    ["permissions", job.permissions === undefined],
    ["environment", job.environment === undefined],
    ["secret", !/\bsecrets\b|id-token/u.test(JSON.stringify(job))],
  ])
    .filter(([, safe]) => !safe)
    .map(([name]) => name);

const verifyJob = workflowJob("verify");
/**
 * Changed copies of the merged job, each with the check that must refuse it.
 * @type {ReadonlyArray<readonly [string, Record<string, unknown>, string]>}
 */
const VERIFY_MISTAKES = [
  [
    "the id-token",
    { ...verifyJob, permissions: { ["id-token"]: "write" } },
    "permissions",
  ],
  [
    "the npm environment",
    { ...verifyJob, environment: "npm-publish" },
    "environment",
  ],
  [
    "a stored token",
    {
      ...verifyJob,
      env: {
        ...requireRecord(verifyJob.env),
        ["TOKEN"]: "${{ secrets.NPM_TOKEN }}",
      },
    },
    "secret",
  ],
];

void test("waits for npm, then installs the release, with no token and no id-token", () => {
  // npm takes up to twenty minutes to serve a version it accepted. The wait
  // reads the public registry and needs no credential, so it holds no token. The install after it runs third-party code:
  // the one job holds nothing.
  const verify = workflowJob("verify");
  assert.deepEqual(verifyJobProblems(verify), []);
  assert.equal(
    verify.if,
    "!cancelled() && needs.build.result == 'success' && needs.publish.result == 'success'",
  );
  assert.deepEqual(commandsOf("verify"), [
    NODE_WRITE_ACCESS,
    LIST_CHECK,
    FILE_CHECK,
    'node scripts/release/publish/publish-npm.mjs served --directory "$ARTIFACTS" --version "$VERSION"',
    'node scripts/release/verify/installed-lifecycle.mjs --version "$VERSION"',
  ]);
  assert.doesNotMatch(commandsOf("publish").join("\n"), /served/u);
  assert.match(source, /No id-token here: the install runs/u);
  stepsOf("verify").forEach((step) => {
    assert.equal(step.if, undefined);
    assert.equal(step["continue-on-error"], undefined);
  });
  VERIFY_MISTAKES.forEach(([name, changed, problem]) => {
    assert.ok(verifyJobProblems(changed).includes(problem), name);
  });
});

void test("tags canary versions only", () => {
  const command = commandsOf("release").join("\n");
  assert.match(command, /\*-canary\.\*\) ;;/u);
  assert.ok(command.indexOf("exit 1") < command.indexOf("gh release create"));
  assert.match(command, /--prerelease/u);
});

void test("stores no npm credential: the workflow reads one secret, the denylist", () => {
  // The denylist secret (GEN) holds terms to refuse, no authority to publish.
  // npm takes the two OIDC jobs' identity instead of a token (D-276), and
  // provenance stays off: npm makes none for a private repository.
  assert.doesNotMatch(
    source,
    /\bsecrets\b(?!\.MAIA_GEN_DENYLIST\b)|NPM_TOKEN|NODE_AUTH_TOKEN|_authToken|NPM_CONFIG_USERCONFIG|registry-url|--provenance(?!=false)/u,
  );
});

const OIDC_JOBS = new Set(["publish", "latest"]);
const OIDC_PERMISSIONS = { contents: "read", ["id-token"]: "write" };
const OIDC_ACTIONS = [
  "actions/checkout",
  "actions/setup-node",
  "actions/download-artifact",
];
const INSTALLS =
  /\b(?:pnpm|yarn|bun|npx)\b|\bnpm (?:ci|install|i|add|exec|x|run)\b|run_install|cache-dependency-path/u;
/** The actions a job uses, without their pins. @param {ReadonlyArray<Record<string, unknown>>} steps */
const actionsOf = (steps) =>
  steps.flatMap(({ uses }) =>
    uses === undefined ? [] : [String(uses).replace(/@.*$/u, "")],
  );

/**
 * Why a job may not hold the npm OIDC token, or nothing when it may. The token
 * publishes every package, so the job holds no other authority, installs
 * nothing but the pinned npm, runs first-party actions alone, on the runner
 * itself and not in a container image, and reads no secret, in whatever
 * spelling (`secrets.X`, `secrets['X']`, `toJSON(secrets)`); main alone may
 * deploy to its environment.
 * @param {Record<string, unknown>} job
 */
const oidcJobProblems = (job) => {
  assert.ok(Array.isArray(job.steps));
  const steps = job.steps.map(requireRecord);
  const text = JSON.stringify(steps.filter(({ run }) => run !== PINNED_NPM));
  const actions = actionsOf(steps);
  /** @type {ReadonlyArray<readonly [string, boolean]>} */
  const checks = [
    [
      "permissions",
      JSON.stringify(job.permissions) === JSON.stringify(OIDC_PERMISSIONS),
    ],
    ["runner", job["runs-on"] === "ubuntu-latest"],
    ["environment", job.environment === "npm-publish"],
    ["install", !INSTALLS.test(text)],
    ["action", actions.every((action) => OIDC_ACTIONS.includes(action))],
    ["secret", !/\bsecrets\b/u.test(JSON.stringify(job))],
    ["container", job.container === undefined && job.services === undefined],
  ];
  return checks.filter(([, safe]) => !safe).map(([name]) => name);
};

void test("gives the OIDC jobs the token and read access alone, and lets them install nothing but the pinned npm", () => {
  OIDC_JOBS.forEach((name) => {
    assert.deepEqual(oidcJobProblems(workflowJob(name)), [], name);
  });
  // The first-party actions alone, and no dependency cache to restore.
  assert.deepEqual(actionsOf(stepsOf("publish")), OIDC_ACTIONS);
  OIDC_JOBS.forEach((name) => {
    assert.equal(
      requireRecord(stepUsing(name, "setup-node").with)[
        "package-manager-cache"
      ],
      false,
      name,
    );
  });
});

const publishJob = workflowJob("publish");
/** The publish job with one more step. @param {Record<string, unknown>} step */
const withStep = (step) => ({
  ...publishJob,
  steps: [...stepsOf("publish"), step],
});
/**
 * Changed copies of the publish job, each with the check that must refuse it.
 * @type {ReadonlyArray<readonly [string, Record<string, unknown>, string]>}
 */
const OIDC_MISTAKES = [
  [
    "pnpm install",
    withStep({ run: "pnpm install --frozen-lockfile" }),
    "install",
  ],
  ["npm ci", withStep({ run: "npm ci" }), "install"],
  ["npm install", withStep({ run: "npm install left-pad" }), "install"],
  [
    "another global package",
    withStep({ run: `${PINNED_NPM} left-pad` }),
    "install",
  ],
  ["a package script", withStep({ run: "npm run build" }), "install"],
  ["npx", withStep({ run: "npx --yes semantic-release" }), "install"],
  [
    "a dependency cache",
    withStep({
      uses: "actions/setup-node@v7",
      with: { ["cache-dependency-path"]: "pnpm-lock.yaml" },
    }),
    "install",
  ],
  [
    "the pnpm action",
    withStep({ uses: "pnpm/action-setup@v6", with: { version: "11.20.0" } }),
    "install",
  ],
  [
    "a third-party action",
    withStep({ uses: "JS-DevTools/npm-publish@v4" }),
    "action",
  ],
  [
    "contents: write",
    { ...publishJob, permissions: { ...OIDC_PERMISSIONS, contents: "write" } },
    "permissions",
  ],
  [
    "packages: write",
    { ...publishJob, permissions: { ...OIDC_PERMISSIONS, packages: "write" } },
    "permissions",
  ],
  ["write-all", { ...publishJob, permissions: "write-all" }, "permissions"],
  [
    "the workflow's default permissions",
    { ...publishJob, permissions: undefined },
    "permissions",
  ],
  [
    "a stored token",
    withStep({ env: { ["TOKEN"]: "${{ secrets.NPM_TOKEN }}" }, run: "true" }),
    "secret",
  ],
  [
    "a stored token in brackets",
    withStep({
      env: { ["TOKEN"]: "${{ secrets['NPM_TOKEN'] }}" },
      run: "true",
    }),
    "secret",
  ],
  [
    "every secret at once",
    withStep({ env: { ["ALL"]: "${{ toJSON(secrets) }}" }, run: "true" }),
    "secret",
  ],
  ["a job container", { ...publishJob, container: "node:24" }, "container"],
  [
    "a service container",
    { ...publishJob, services: { registry: { image: "verdaccio/verdaccio" } } },
    "container",
  ],
  [
    "npm installed with its scripts",
    withStep({ run: PINNED_NPM.replace(" --ignore-scripts", "") }),
    "install",
  ],
  ["no environment", { ...publishJob, environment: undefined }, "environment"],
  [
    "a self-hosted runner",
    { ...publishJob, ["runs-on"]: "self-hosted" },
    "runner",
  ],
];

void test("the OIDC job check fails on an install step, a wider permission, another action, a secret, a container or a missing environment", () => {
  OIDC_MISTAKES.forEach(([name, job, problem]) => {
    assert.ok(oidcJobProblems(job).includes(problem), name);
  });
});

void test("runs the publish steps in order: npm, digests, publish", () => {
  assert.deepEqual(commandsOf("publish"), [
    PINNED_NPM,
    LIST_CHECK,
    FILE_CHECK,
    'node scripts/release/publish/publish-npm.mjs publish --directory "$ARTIFACTS" --version "$VERSION"',
  ]);
  // Nothing follows the publish, and a failed step stops the job.
  assert.equal(
    stepRunning("publish", /publish-npm\.mjs publish/u),
    stepsOf("publish").at(-1),
  );
  stepsOf("publish").forEach((step) => {
    assert.equal(step.if, undefined);
    assert.equal(step["continue-on-error"], undefined);
    assert.equal(step.env, undefined);
  });
  assert.deepEqual(Object.keys(requireRecord(workflowJob("publish").env)), [
    "ARTIFACTS",
    "DIGESTS",
    "VERSION",
  ]);
});

void test("hands the digest of the digest list from the build to the publish and the wait as a job output", () => {
  // A job output travels through GitHub, not through the artifact store, so a
  // job that runs between the build and the publish cannot change it.
  assert.deepEqual(workflowJob("build").outputs, {
    digests: "${{ steps.digests.outputs.sha256 }}",
  });
  const record = stepsOf("build").findIndex(({ id }) => id === "digests");
  assert.ok(
    record >
      stepPosition(
        "build",
        stepRunning("build", /maia-install\.json > SHA256SUMS/u),
      ),
  );
  ["publish", "verify"].forEach((name) => {
    const job = workflowJob(name);
    assert.ok(Array.isArray(job.needs) && job.needs.includes("build"), name);
    assert.equal(
      requireRecord(job.env).DIGESTS,
      "${{ needs.build.outputs.digests }}",
    );
    const list = stepRunning(name, /"\$DIGESTS"/u);
    assert.equal(list["working-directory"], ".artifacts/npm", name);
    assert.equal(list.run, LIST_CHECK, name);
  });
});

void test("holds the OIDC token in the two jobs that write to npm alone", () => {
  Object.keys(requireRecord(workflow.jobs))
    .filter((name) => !OIDC_JOBS.has(name))
    .forEach((name) => {
      assert.doesNotMatch(
        JSON.stringify(workflowJob(name).permissions ?? {}),
        /id-token/u,
        name,
      );
      assert.equal(workflowJob(name).environment, undefined, name);
    });
  assert.deepEqual(workflowJob("release").permissions, releasePermissions);
  assert.deepEqual(workflow.permissions, { contents: "read" });
});

/** The release scripts below scripts/release, as paths from it, without tests and the publisher. */
const releaseScripts = () =>
  readdirSync(`${repositoryRoot}/scripts/release`, {
    encoding: "utf8",
    recursive: true,
  }).filter(
    (file) =>
      file.endsWith(".mjs") &&
      !file.endsWith(".test.mjs") &&
      file !== "publish/publish-npm.mjs",
  );

void test("uses pnpm everywhere but the npm registry writes", () => {
  const npmCommand = /(?<![\w-])np[mx](?![\w-])/u;
  Object.keys(requireRecord(workflow.jobs)).forEach((name) => {
    const writes = OIDC_JOBS.has(name);
    const commands = commandsOf(name);
    const script = commands.join("\n").includes("publish-npm.mjs");
    assert.equal(script, writes || name === "verify", name);
    assert.deepEqual(
      commands.filter((run) => npmCommand.test(run)),
      writes ? [PINNED_NPM] : [],
      name,
    );
  });
  const scripts = releaseScripts();
  assert.ok(scripts.includes("verify/installed-lifecycle.mjs"));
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
    "desktop",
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
  "release edit")
    while [ $# -gt 0 ]; do
      [ "$1" = --notes-file ] && cp "$2" "$FAKE_RELEASE/notes"
      shift
    done ;;
  "release upload" | "release create")
    shift 3
    clobber=0
    notes=0
    for argument in "$@"; do [ "$argument" = --clobber ] && clobber=1; done
    for argument in "$@"; do
      [ $notes = 1 ] && { cp "$argument" "$FAKE_RELEASE/notes"; notes=0; continue; }
      [ "$argument" = --notes-file ] && { notes=1; continue; }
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
// The changelog as the tag holds it, with this release's entry on top.
const RELEASE_CHANGELOG = renderChangelog({
  changelog: readFileSync(`${repositoryRoot}/CHANGELOG.md`, "utf8"),
  date: "2026-11-19",
  previous: "v0.1.0-canary.8",
  pulls: [{ number: 42, title: "fix(node): keep the release notes short" }],
  version: RELEASE_VERSION,
});
const REFERENCE_ASSETS = {
  ...BUILT_REFERENCES,
  [CHANGELOG_NAME]: RELEASE_CHANGELOG,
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
  const notes = join(work, "release", "notes");
  return {
    ...(existsSync(notes) ? { notes: readFileSync(notes, "utf8") } : {}),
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
  ["PATH"]: `${join(work, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin`,
  ["REFERENCES"]: join(work, "references"),
  ["RELEASE_SHA"]: "0".repeat(40),
  ["RUNNER_TEMP"]: work,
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
    // Actions runs a step's script with -e, so a failed command ends it.
    const result = spawnSync("sh", ["-e", "-c", String(step?.run)], {
      cwd: repositoryRoot,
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
  new URL("publish/web-release.mjs", import.meta.url),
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
        "scripts/release/publish/web-release.mjs",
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

void test("gives the release this version's changelog entry as its notes, never GitHub's generated list", () => {
  const expected = releaseNotes(RELEASE_CHANGELOG, RELEASE_VERSION);
  assert.match(
    expected,
    /^### Fixed\n\n- keep the release notes short \(#42\)/u,
  );
  [{}, { published: { ["SHA256SUMS"]: "sums" } }].forEach((input) => {
    const result = runReleaseStep(input);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.notes, expected);
    assert.equal(
      result.log.some((line) => line.includes("--generate-notes")),
      false,
    );
  });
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
    /repository_dispatch|DISPATCH|secrets\.(?!MAIA_GEN_DENYLIST\b)/u,
  );
  assert.equal(workflowJob("build").permissions, undefined);
  assert.deepEqual(workflowJob("release").permissions, releasePermissions);
});

const CHANGELOG_STEP = "Write the changelog entry and tag the release commit";
const changelogScript = fileURLToPath(
  new URL("notes/changelog.mjs", import.meta.url),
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
    "scripts/release/notes/changelog.mjs",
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

/**
 * Runs a step's script as written, in `work`.
 * @param {string} work @param {unknown} run @param {NodeJS.ProcessEnv} environment
 */
const runIn = (work, run, environment) =>
  spawnSync("sh", ["-e", "-c", String(run)], {
    cwd: work,
    env: { ["PATH"]: process.env.PATH ?? "/usr/bin:/bin", ...environment },
  }).status;

void test(
  "refuses a digest list that is not the one the build reported",
  {
    // The release jobs run on Linux; macOS's sha256sum cannot --check a
    // list it reads from a pipe.
    skip:
      process.platform === "linux"
        ? false
        : "the release jobs that check the digest list run on Linux",
  },
  () => {
    withWork((work) => {
      const list = join(work, "SHA256SUMS");
      const output = join(work, "output");
      writeFileSync(list, "0a  maiaos-node-0.1.0-canary.9.tgz\n");
      const record = stepsOf("build").find(({ id }) => id === "digests");
      const written = { ["ARTIFACTS"]: work, ["GITHUB_OUTPUT"]: output };
      assert.equal(runIn(work, record?.run, written), 0);
      const reported = /^sha256=([0-9a-f]{64})\n$/u.exec(
        readFileSync(output, "utf8"),
      )?.[1];
      assert.ok(reported, "the build reports a SHA-256 digest");
      assert.equal(runIn(work, LIST_CHECK, { ["DIGESTS"]: reported }), 0);
      // A build that reported nothing proves nothing.
      assert.notEqual(runIn(work, LIST_CHECK, { ["DIGESTS"]: "" }), 0);
      writeFileSync(list, "0b  maiaos-node-0.1.0-canary.9.tgz\n");
      assert.notEqual(runIn(work, LIST_CHECK, { ["DIGESTS"]: reported }), 0);
    });
  },
);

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
  new URL("notes/documentation-bundle.mjs", import.meta.url),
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
    "scripts/release/notes/documentation-bundle.mjs",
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

void test("builds the Nightly macOS app on a hosted macOS runner once the release exists, signed ad hoc, and smoke-tests it as a download", () => {
  const job = workflowJob("desktop");
  assert.equal(job["runs-on"], "macos-latest");
  assert.deepEqual(job.needs, ["plan", "release"]);
  assert.equal(
    job.if,
    `!cancelled() && needs.plan.outputs.publish == 'true' && (needs.plan.outputs.release != 'true' || needs.release.result == 'success') && ${SAME_REPOSITORY}`,
  );
  assert.equal(job.permissions, undefined);
  assert.equal(
    requireRecord(job.env).DMG,
    `\${{ github.workspace }}/.artifacts/desktop/${DMG_NAME}`,
  );
  assert.ok(
    stepsOf("desktop").every((step) => step["continue-on-error"] === undefined),
  );
  // No package cache that a later run on main could restore.
  const node = requireRecord(stepUsing("desktop", "setup-node").with);
  assert.equal(node["package-manager-cache"], false);
  assert.equal(node.cache, undefined);
});

void test("signs the macOS app ad hoc, then checks and smoke-tests the disk image before it records its digest", () => {
  const build = stepRunning(
    "desktop",
    /^pnpm --filter @maiaos\/desktop build:nightly$/u,
  );
  assert.deepEqual(build.env, {
    ["APPLE_SIGNING_IDENTITY"]: "-",
    ["MAIA_DESKTOP_NODE_RELEASE"]:
      "${{ needs.plan.outputs.release == 'true' && needs.plan.outputs.version || 'canary' }}",
    ["MAIA_SOURCE_REVISION"]: "${{ env.RELEASE_SHA }}",
  });
  const order = [
    /pnpm --filter @maiaos\/node\.\.\. build/u,
    /build:nightly/u,
    /codesign --verify --deep --strict/u,
    /^node scripts\/release\/verify\/desktop-smoke\.mjs --dmg "\$DMG"$/u,
    /shasum -a 256/u,
  ].map((pattern) => stepIndex("desktop", pattern));
  assert.deepEqual(
    order,
    order.toSorted((left, right) => left - right),
  );
  const upload = requireRecord(stepUsing("desktop", "upload-artifact").with);
  assert.equal(upload["if-no-files-found"], "error");
  assert.equal(
    upload.path,
    `.artifacts/desktop/${DMG_NAME}\n.artifacts/desktop/maia-desktop.SHA256SUMS\n`,
  );
});

void test("takes the image the channel build names and leaves quarantine to the smoke test", () => {
  stepRunning(
    "desktop",
    new RegExp(`bundle/dmg/${DMG_NAME.replaceAll(".", "\\.")} "\\$DMG"\n`, "u"),
  );
  // The smoke test quarantines its own copy of the image; the job never
  // marks the file it ships.
  assert.doesNotMatch(
    commandsOf("desktop").join("\n"),
    /xattr|com\.apple\.quarantine/u,
  );
});

void test("attaches the disk image under its contract name, after checking it, with write access and no third-party code", () => {
  const job = workflowJob("desktop-release");
  assert.equal(job["runs-on"], hosted);
  assert.deepEqual(job.needs, ["plan", "release", "desktop"]);
  assert.deepEqual(job.permissions, { contents: "write" });
  assert.deepEqual(actionsOf(stepsOf("desktop-release")), [
    "actions/download-artifact",
  ]);
  assert.doesNotMatch(JSON.stringify(stepsOf("desktop-release")), INSTALLS);
  assert.equal(
    requireRecord(job.env).DIGEST,
    "${{ needs.desktop.outputs.sha256 }}",
  );
});

void test("attaches the disk image once, after its digest, and never replaces it", () => {
  const commands = commandsOf("desktop-release");
  assert.deepEqual(commands.length, 2);
  assert.match(
    String(commands[0]),
    new RegExp(
      `^printf '%s  ${DMG_NAME}\\\\n' "\\$DIGEST" \\| sha256sum --check --strict$`,
      "mu",
    ),
  );
  const attach = String(commands[1]);
  assert.match(
    attach,
    new RegExp(`gh release upload "v\\$VERSION" ${DMG_NAME} --repo`, "u"),
  );
  // Never --clobber the disk image: a published file never changes.
  assert.doesNotMatch(attach, new RegExp(`${DMG_NAME}[^\\n]*--clobber`, "u"));
  assert.ok(
    attach.indexOf("maia-desktop.SHA256SUMS") < attach.lastIndexOf(DMG_NAME),
  );
});

void test("keeps the macOS app out of the npm path: no npm job waits for it, and it leaves the release's SHA256SUMS alone", () => {
  ["publish", "verify", "release", "latest"].forEach((name) => {
    const needs = new Set([workflowJob(name).needs].flat());
    assert.ok(!needs.has("desktop"), name);
    assert.ok(!needs.has("desktop-release"), name);
  });
  // `maia release install` refuses a SHA256SUMS line it does not know.
  ["desktop", "desktop-release"].forEach((name) => {
    assert.doesNotMatch(
      commandsOf(name).join("\n"),
      /(?<![\w.-])SHA256SUMS/u,
      name,
    );
  });
  // A failed release, macOS build or smoke test attaches nothing.
  ["release", "desktop"].forEach((job) => {
    assert.equal(
      holds(workflowJob("desktop-release").if, {
        ...releasable,
        [`needs.${job}.result`]: "failure",
      }),
      false,
      job,
    );
  });
});

/** The program `installedImports` runs: it walks a module's imports. */
const IMPORT_WALK = `import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { SourceTextModule } from "node:vm";
const seen = new Set();
const found = [];
const visit = (url) => {
  if (seen.has(url)) return;
  seen.add(url);
  const text = readFileSync(new URL(url), "utf8");
  const module = new SourceTextModule(
    url.endsWith(".ts") ? stripTypeScriptTypes(text) : text,
    { identifier: url },
  );
  module.moduleRequests.forEach(({ specifier }) => {
    if (/^[.]{1,2}\\//u.test(specifier)) visit(new URL(specifier, url).href);
    else if (!specifier.startsWith("node:")) found.push(specifier);
  });
};
visit(process.argv[1]);
process.stdout.write(JSON.stringify(found));`;

/**
 * The static imports a script reaches, through its relative static imports,
 * that need an install: anything but `node:`. A dynamic `import()` is not
 * among them. Node parses each module, stripping a
 * TypeScript file's types as it does when it runs one, without running it,
 * so a specifier inside a string, such as a probe's source, is not one.
 * @param {string} script
 */
const installedImports = (script) => {
  const walk = spawnSync(
    process.execPath,
    [
      "--experimental-vm-modules",
      "--no-warnings",
      "--input-type=module",
      "--eval",
      IMPORT_WALK,
      pathToFileURL(script).href,
    ],
    { encoding: "utf8" },
  );
  assert.equal(walk.status, 0, walk.stderr);
  return /** @type {unknown} */ (JSON.parse(walk.stdout));
};

/**
 * The commands a job runs before its first `pnpm install`, with the part of
 * the installing command before it; every command of a job without one.
 * @param {string} name
 */
const preInstallCommands = (name) => {
  const commands = commandsOf(name);
  const install = commands.findIndex((run) => run.includes("pnpm install"));
  if (install === -1) return commands;
  const installing = commands[install] ?? "";
  return [
    ...commands.slice(0, install),
    installing.slice(0, installing.indexOf("pnpm install")),
  ];
};

void test("a release job runs no script that statically imports a package before it installs them", () => {
  // test-linux and verify run the lifecycle check on a bare checkout, and
  // plan runs the identifier scan before its install; a package import
  // there fails when a release publishes, and no earlier. This covers the
  // static imports of the `.mjs` paths the commands name.
  const scripts = Object.keys(requireRecord(workflow.jobs)).flatMap((name) =>
    preInstallCommands(name).flatMap((run) =>
      [...run.matchAll(/[\w./-]*scripts\/[\w./-]+\.mjs/gu)].map(
        ([path]) => path,
      ),
    ),
  );
  assert.ok(scripts.includes("scripts/release/verify/installed-lifecycle.mjs"));
  assert.ok(scripts.includes("scripts/quality/genericity.mjs"));
  [...new Set(scripts)].forEach((script) => {
    assert.deepEqual(
      installedImports(join(repositoryRoot, script)),
      [],
      script,
    );
  });
});
