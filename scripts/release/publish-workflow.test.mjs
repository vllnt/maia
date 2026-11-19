import assert from "node:assert/strict";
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
  REFERENCE_INDEX_NAME,
} from "./reference-assets.mjs";
import { mayPublish } from "./release-plan.mjs";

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
  assert.equal(job["runs-on"], "linux-4vcpu");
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

void test("embeds that process host in the macOS build, pinned to the release commit", () => {
  assert.deepEqual(workflowJob("build").needs, ["plan", "linux-host"]);
  const download = stepUsing("build", "download-artifact");
  assert.deepEqual(download.with, {
    name: "linux-process-host",
    path: ".artifacts/linux-process-host",
  });
  const compile = stepRunning("build", /pnpm --filter @maiaos\/node\.\.\./u);
  assert.ok(stepPosition("build", download) < stepPosition("build", compile));
  assert.deepEqual(compile.env, {
    ["MAIA_NODE_PREBUILT_LINUX_PROCESS_HOST"]:
      "${{ github.workspace }}/.artifacts/linux-process-host/maia-process-host-linux-x64",
    ["MAIA_RELEASE_VERSION"]: "${{ needs.plan.outputs.version }}",
    ["MAIA_SOURCE_REVISION"]: "${{ env.RELEASE_SHA }}",
  });
});

void test("tests the packed tarballs on Linux before anything publishes", () => {
  const job = workflowJob("test-linux");
  assert.equal(job["runs-on"], "linux-4vcpu");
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
  const run = commandsOf("test-linux").find((command) =>
    command.includes("installed-lifecycle.mjs"),
  );
  assert.match(String(run), /systemd-run [^]*-p Delegate=yes/u);
  assert.match(String(run), /--uid=\$\(id -u\)/u);
});

void test("starts the installed Node with a Node.js that only the runner can write", () => {
  // A runner image may keep the tool cache world-writable, and the Node refuses
  // a runtime that group or others can write. The test-linux job starts it,
  // and a step env of RUNNER_TOOL_CACHE does not move setup-node off it.
  const steps = stepsOf("test-linux");
  const setup = steps.indexOf(stepUsing("test-linux", "setup-node"));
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
  assert.equal(job.if, undefined);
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
        /shasum -a 256 -- \*\.tgz maia-install\.json > SHA256SUMS/u,
      ),
  );
  assert.doesNotMatch(
    commandsOf("build").join("\n"),
    /shasum -a 256 -- \*\.tgz > SHA256SUMS/u,
  );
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
 * Whether a job condition holds, for conditions made of `&&` and comparisons
 * of a context value with `true` or a string, which is all the workflow uses.
 * @param {unknown} condition @param {Readonly<Record<string, unknown>>} context
 */
const holds = (condition, context) => {
  assert.equal(typeof condition, "string", "the job has a condition");
  return String(condition)
    .split(" && ")
    .every((comparison) => {
      const match = /^(\S+) (==|!=) (true|'[^']*')$/u.exec(comparison);
      assert.ok(match, `${comparison} is a comparison this test evaluates`);
      const [, name = "", operator, literal = ""] = match;
      const expected = literal === "true" ? true : literal.slice(1, -1);
      return (context[name] === expected) === (operator === "==");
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

void test("publishes and moves latest only for a real run of main", () => {
  const main = "refs/heads/main";
  const branch = "refs/heads/feat/my-change";
  const everything = { latest: true, publish: true, release: true };
  const nothing = { latest: false, publish: false, release: false };
  [
    ["a green push to main", { ref: main }, everything],
    ["a dispatch from main", { dryRun: false, ref: main }, everything],
    ["a dry run from main", { dryRun: true, ref: main }, nothing],
    ["a dispatch from a branch", { dryRun: false, ref: branch }, nothing],
    ["a dry run from a branch", { dryRun: true, ref: branch }, nothing],
  ].forEach(([name, run, expected]) => {
    assert.deepEqual(
      mutatingJobsRunning(/** @type {{ ref: string }} */ (run)),
      expected,
      String(name),
    );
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
    ["publish", "release", "latest"].forEach((name) => {
      assert.equal(
        holds(workflowJob(name).if, afterEverything),
        runs,
        `${name} for ${ref} with dry-run ${String(dryRun)}`,
      );
    });
  });
});

void test("moves latest to every canary that publishes, only after the release is recorded", () => {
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

void test("runs on hosted runners only the jobs that need npm OIDC or macOS", () => {
  // npm trusted publishing needs a GitHub-hosted runner, and the pool
  // has no macOS; every other job runs on the Linux pool.
  assert.deepEqual(
    Object.keys(requireRecord(workflow.jobs))
      .filter(
        (name) => !String(workflowJob(name)["runs-on"]).startsWith("linux-"),
      )
      .map((name) => [name, workflowJob(name)["runs-on"]]),
    [
      ["build", "macos-15"],
      ["publish", "ubuntu-latest"],
      ["latest", "ubuntu-latest"],
    ],
  );
  assert.equal(workflowJob("release")["runs-on"], "linux-2vcpu");
});

void test("tags canary versions only", () => {
  const command = commandsOf("release").join("\n");
  assert.match(command, /\*-canary\.\*\) ;;/u);
  assert.ok(command.indexOf("exit 1") < command.indexOf("gh release create"));
  assert.match(command, /--prerelease/u);
});

void test("publishes through OIDC with no stored credential", () => {
  // The denylist secret (GEN) holds terms to refuse, no authority to publish.
  assert.doesNotMatch(
    source,
    /secrets\.(?!MAIA_GEN_DENYLIST\b)|NPM_TOKEN|NODE_AUTH_TOKEN|registry-url|--provenance(?!=false)/u,
  );
  const publish = workflowJob("publish");
  assert.equal(publish["runs-on"], "ubuntu-latest");
  assert.deepEqual(publish.permissions, {
    contents: "read",
    ["id-token"]: "write",
  });
  ["plan", "linux-host", "build", "test-linux", "verify", "release"].forEach(
    (name) => {
      assert.doesNotMatch(
        JSON.stringify(workflowJob(name).permissions ?? {}),
        /id-token/u,
      );
    },
  );
  assert.deepEqual(workflowJob("release").permissions, releasePermissions);
  assert.deepEqual(workflow.permissions, { contents: "read" });
});

void test("uses pnpm everywhere but the OIDC registry write", () => {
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
    "build",
    "test-linux",
    "publish",
    "verify",
    "latest",
  ].forEach((name) => {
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
const REFERENCE_ASSETS = Object.fromEntries(
  buildReferenceAssets({
    sha: "0".repeat(40),
    sources: { cliHelp: {}, configSchema: {}, sdkApi: {} },
    version: RELEASE_VERSION,
  }),
);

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
  assert.deepEqual(result.kept, { ...LOCAL_ASSETS, ...REFERENCE_ASSETS });
});

void test("refuses to replace a published reference whose bytes differ", () => {
  const published = { [REFERENCE_INDEX_NAME]: "other bytes" };
  const result = runReleaseStep({ published });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /differs/u);
  assert.deepEqual(result.kept, published);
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
