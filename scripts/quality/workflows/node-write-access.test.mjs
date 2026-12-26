import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import {
  nodeWriteAccessStep,
  requireRecord,
  workflowFiles,
} from "./testing/workflows.mjs";

/**
 * Each job whose step after `actions/setup-node` is not the one that removes
 * group and other write access from Node.js, as `file: job`.
 * @param {ReadonlyArray<{ file: string; parsed: Record<string, unknown> }>} files
 */
const unprotectedNodeSetups = (files) =>
  files.flatMap(({ file, parsed }) =>
    Object.entries(requireRecord(parsed.jobs)).flatMap(([name, job]) => {
      const { steps } = requireRecord(job);
      if (!Array.isArray(steps)) return [];
      return steps
        .map(requireRecord)
        .flatMap((step, index, all) =>
          String(step.uses ?? "").startsWith("actions/setup-node@") &&
          !isDeepStrictEqual(all[index + 1], nodeWriteAccessStep)
            ? [`${file}: ${name}`]
            : [],
        );
    }),
  );

/**
 * The jobs that set up Node.js without the write-access step, each with its
 * reason: none runs Maia's Node runtime check, which refuses a runtime that
 * group or others may write.
 */
const nodeWriteAccessLeftOut = Object.freeze({
  "genericity-fork.yml: genericity":
    "the fork scan runs the genericity script alone, and keeps its steps to the few it names",
  "native-canary.yml: native-canary":
    "the native canary builds and checks the native programs, and reports without failing the job",
  "native-canary.yml: native-gate-pinned":
    "the pinned native gate runs the native programs' check and the gate alone",
  "publish.yml: latest":
    "the OIDC job runs npm and the publish script alone, and installs nothing else",
  "publish.yml: publish":
    "the OIDC job runs npm and the publish script alone, and installs nothing else",
});

// The ubuntu-26.04 image ships Node.js 24.24.0 in its tool cache with files
// that group or others may write, setup-node uses that copy unchanged, and
// the Node service refuses such a runtime. A new job that sets up Node.js
// either runs the step or joins the list above with its reason.
void test("every step that sets up Node.js is followed by the one that removes group and other write access, or its job is left out with a reason", () => {
  const files = workflowFiles();
  assert.ok(
    files.some(({ parsed }) =>
      JSON.stringify(parsed).includes('"actions/setup-node@'),
    ),
  );
  assert.deepEqual(
    unprotectedNodeSetups(files).toSorted(),
    Object.keys(nodeWriteAccessLeftOut).toSorted(),
  );
  Object.entries(nodeWriteAccessLeftOut).forEach(([job, reason]) => {
    assert.match(reason, /\S/u, job);
  });
});

/** A file's permission bits. @param {string} path */
const permissions = (path) => statSync(path).mode & 0o777;

/** An empty file with these permissions. @param {string} path @param {number} mode */
const writeWithMode = (path, mode) => {
  writeFileSync(path, "");
  chmodSync(path, mode);
};

/**
 * A runner in miniature for the write-access step under `root`: the commands
 * a step may use and no Node.js, a tool cache holding a Node.js anyone may
 * write, another outside it, and the job's working directory, which a failed
 * lookup once changed.
 * @param {string} root
 */
const writeAccessRunner = (root) => {
  const tools = `${root}/tools`;
  const install = `${root}/cache/node/24.24.0/x64`;
  [tools, `${install}/bin`, `${root}/work`, `${root}/outside`].forEach(
    (folder) => mkdirSync(folder, { recursive: true }),
  );
  const [bash = "", ...commands] = ["bash", "chmod", "dirname", "realpath"].map(
    (name) =>
      spawnSync("bash", ["-c", `type -P ${name}`], {
        encoding: "utf8",
      }).stdout.trim(),
  );
  commands.forEach((found) => {
    symlinkSync(found, `${tools}/${found.split("/").at(-1) ?? ""}`);
  });
  writeWithMode(`${install}/bin/node`, 0o777);
  chmodSync(`${install}/bin`, 0o777);
  writeWithMode(`${root}/work/file`, 0o666);
  writeWithMode(`${root}/outside/node`, 0o777);
  const run = (/** @type {Record<string, string>} */ extra) =>
    spawnSync(bash, ["-e", "-c", nodeWriteAccessStep.run], {
      cwd: `${root}/work`,
      encoding: "utf8",
      env: { ["PATH"]: tools, ...extra },
    });
  return { cache: `${root}/cache`, install, run, tools };
};

void test("the write-access step fails, and changes nothing, when it finds no Node.js in the tool cache", (context) => {
  // Its real path: realpath resolves a temporary folder that is a link.
  const root = realpathSync(mkdtempSync(`${tmpdir()}/node-write-access-`));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const { cache, install, run, tools } = writeAccessRunner(root);
  const cacheNamed = { ["RUNNER_TOOL_CACHE"]: cache };
  assert.notEqual(run(cacheNamed).status, 0, "no Node.js on PATH");
  const elsewhere = run({
    ...cacheNamed,
    ["PATH"]: `${root}/outside:${tools}`,
  });
  assert.notEqual(elsewhere.status, 0, "a Node.js outside the tool cache");
  const noCache = run({ ["PATH"]: `${install}/bin:${tools}` });
  assert.notEqual(noCache.status, 0, "no tool cache named");
  assert.equal(permissions(`${root}/outside/node`), 0o777);
  assert.equal(permissions(`${install}/bin/node`), 0o777);
  assert.equal(permissions(`${root}/work/file`), 0o666);
});

void test("the write-access step removes group and other write access from the Node.js in the tool cache", (context) => {
  // Its real path: realpath resolves a temporary folder that is a link.
  const root = realpathSync(mkdtempSync(`${tmpdir()}/node-write-access-`));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const { cache, install, run, tools } = writeAccessRunner(root);
  mkdirSync(`${root}/linked`);
  symlinkSync(`${install}/bin/node`, `${root}/linked/node`);
  const cached = run({
    ["PATH"]: `${root}/linked:${tools}`,
    ["RUNNER_TOOL_CACHE"]: cache,
  });
  assert.equal(cached.status, 0, cached.stderr);
  assert.equal(permissions(`${install}/bin/node`), 0o755);
  assert.equal(permissions(`${install}/bin`), 0o755);
});

void test("a job that sets up Node.js without removing write access is reported", () => {
  const setup = {
    uses: "actions/setup-node@0",
    with: { "node-version-file": ".node-version" },
  };
  const planted = {
    file: "planted.yml",
    parsed: {
      jobs: {
        bare: { steps: [setup, { run: "node --version" }] },
        guarded: { steps: [setup, nodeWriteAccessStep] },
        last: { steps: [setup] },
        reusable: { uses: "./.github/workflows/other.yml" },
      },
    },
  };
  assert.deepEqual(unprotectedNodeSetups([planted]), [
    "planted.yml: bare",
    "planted.yml: last",
  ]);
});
