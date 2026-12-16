import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { join } from "node:path";
import process from "node:process";

import { load1, seriesOf } from "./kpi-result.mjs";
import {
  answerOf,
  cli,
  createSession,
  readyNode,
  recordTime,
  stopSession,
  tearDown,
  textAt,
} from "./measure-node.mjs";
import {
  at,
  REPOSITORY_ROOT,
  StoryFailure,
  storyStep,
} from "./onboarding-drive.mjs";

/**
 * The audit-trail story (id.audit): on a set-up Node, the changes of a
 * person's first hour through the public CLI, then the story's own verifier
 * reads them back from the Node's receipts and events. A change the Node
 * refuses, or a verifier that finds a missing receipt, a wrong target or a
 * gap, fails the story; a verifier that cannot judge blocks it.
 *
 * @typedef {import("./measure.mjs").Options} Options
 * @typedef {import("./measure.mjs").Measured} Measured
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Ready} Ready
 * @typedef {Readonly<{ ms: number; settings: ReadonlyArray<string> }>} Sample one run's time and the settings its Node needed
 */

export const VERIFIER = join(
  REPOSITORY_ROOT,
  "scripts/benchmarks/stories/verifiers/audit-trail.mjs",
);

/**
 * `maia project archive` or `restore` of one Project at the revision last
 * seen; resolves with the Project's new revision.
 * @param {Guarded} fixture @param {"archive" | "restore"} action @param {Readonly<{ id: string; revision: string }>} project
 */
const lifecycle = async (fixture, action, { id, revision }) =>
  textAt(
    await cli(
      fixture,
      ["project", action, "--input-stdin", "--yes"],
      JSON.stringify({
        commandId: `audit-project-${action}`,
        expectedRevision: revision,
        projectId: id,
      }),
    ),
    ["project", "revision"],
  );

/**
 * A new Project in the set-up Project's container; resolves with its ID and
 * revision.
 * @param {Guarded} fixture
 */
const createProject = async (fixture) => {
  const container = at(await cli(fixture, ["container", "list"]), [
    "items",
    "0",
  ]);
  const created = await cli(
    fixture,
    ["project", "create", "--input-stdin", "--yes"],
    JSON.stringify({
      commandId: "audit-project-create",
      containerId: textAt(container, ["id"]),
      expectedContainerRevision: textAt(container, ["revision"]),
      name: "Audit trail",
    }),
  );
  return {
    id: textAt(created, ["project", "id"]),
    revision: textAt(created, ["project", "revision"]),
  };
};

/**
 * The first hour's changes: a new Project, a Session that answers and is
 * stopped, then the new Project archived and restored. Each is a step the
 * story judges.
 * @param {Ready} ready
 */
const makeChanges = async (ready) => {
  const { fixture } = ready;
  const project = await storyStep("creating a project", createProject(fixture));
  const { session } = await storyStep(
    "creating a session",
    createSession(ready, "Reply with the word kumquat."),
  );
  await storyStep(
    "the session's answer",
    recordTime(fixture, session, answerOf()),
  );
  await storyStep("stopping the session", stopSession(fixture, session));
  const revision = await storyStep(
    "archiving the project",
    lifecycle(fixture, "archive", project),
  );
  await storyStep(
    "restoring the project",
    lifecycle(fixture, "restore", { id: project.id, revision }),
  );
};

/**
 * The verifier's verdict from its exit code and JSON line: a pass resolves,
 * a failure fails the story, anything else blocks it.
 * @param {number | null} code @param {string} stdout @param {string} stderr
 */
export const verdictOf = (code, stdout, stderr) => {
  if (code === 0) return;
  const line = stdout.trim().split("\n").at(-1) ?? "";
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    parsed = undefined;
  }
  const reason = String(at(parsed, ["reason"]) ?? stderr.trim().slice(-300));
  if (code === 1 && at(parsed, ["result"]) === "fail")
    throw new StoryFailure(`the audit-trail verifier: ${reason}`);
  throw new Error(
    `the audit-trail verifier exited ${String(code)}: ${reason}`.slice(0, 600),
  );
};

/**
 * Runs the story's verifier against the fixture's Node, with the fixture's
 * environment alone, so `MAIA_BENCH_CLI` names its CLI.
 * @param {Guarded} fixture @returns {Promise<void>}
 */
const verified = (fixture) => {
  const child = spawn(process.execPath, [VERIFIER], {
    cwd: fixture.repository,
    env: fixture.environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const [stdout, stderr] = [child.stdout.toArray(), child.stderr.toArray()];
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      Promise.all([stdout, stderr])
        .then(([out, error]) => {
          verdictOf(
            code,
            Buffer.concat(out).toString("utf8"),
            Buffer.concat(error).toString("utf8"),
          );
          resolve();
        })
        .catch(reject);
    });
  });
};

/**
 * One run on a fresh, set-up Node: the clock runs from the first change to
 * the verifier's pass.
 * @param {Options["product"]} product
 * @returns {Promise<Sample>}
 */
const auditOnce = async (product) => {
  const ready = await readyNode(product === undefined ? {} : { product });
  try {
    const began = Date.now();
    await makeChanges(ready);
    await verified(ready.fixture);
    return { ms: Date.now() - began, settings: ready.settings };
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};

/**
 * The audit-trail KPI: `runs` runs, each on its own fresh root, so each
 * change has one receipt to find.
 * @param {Options} options @returns {Promise<Measured>}
 */
export const auditTrail = async ({ product, runs }) => {
  const loads = /** @type {number[]} */ ([]);
  const samples = await Array.from({ length: runs }).reduce(
    (/** @type {Promise<Sample[]>} */ previous) =>
      previous.then(async (done) => {
        loads.push(load1());
        return [...done, await auditOnce(product)];
      }),
    Promise.resolve([]),
  );
  return {
    executor: "codex-cli (stand-in agent)",
    loads,
    notes: [
      "each run is a fresh, set-up Node: a new project, a session that answers and is stopped, the project archived and restored, then the story's verifier reads the receipts and events back",
    ],
    series: [
      seriesOf(
        "audit",
        "ms",
        samples.map(({ ms }) => ms),
      ),
    ],
    settings: [...new Set(samples.flatMap(({ settings }) => settings))],
  };
};
