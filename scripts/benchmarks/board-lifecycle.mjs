import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { cli, runProgram, textAt } from "./measure-node.mjs";
import { at } from "./onboarding-drive.mjs";
import { verifiedKpi } from "./verified-story.mjs";

/**
 * The board-lifecycle story (coord.board), on a default Node: a person
 * moves board tasks through their claims as board.mdx describes. Three
 * tasks sit under one path: a low one, an urgent one and one that needs
 * the urgent one.
 *
 * - The claim of the next ready task takes the urgent one on a 30-second
 *   lease. The Node refuses a second claim and a change at a stale
 *   revision; a renew and a complete with a result settle the task, and
 *   the one that needed it reads `ready`.
 * - The story claims and releases that task; the Node refuses a complete
 *   with the released token.
 * - The CLI refuses a claim of the low task on a 29-second lease. The
 *   story claims it on the 30-second one, the shortest board.mdx allows,
 *   and waits out its lease; the task reads `ready`, and the Node refuses
 *   a complete with the lapsed token.
 * - The story reopens the completed task, then cancels it.
 *
 * The claim tokens stay in this process: the record never holds them.
 *
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Ready} Ready
 * @typedef {Readonly<{ claim?: unknown; id?: unknown; revision?: unknown; state?: unknown }>} Task
 * @typedef {Readonly<{ code: number | null; error?: string; task?: Task }>} Step a `maia --json` call's exit code, and the error code it printed or the task it answered
 * @typedef {Readonly<{ step: Step; token: string }>} Claimed a claim's step and the token it printed once
 */

/** The board path the story's tasks sit under. */
const PATH = "proof/board";

/**
 * The lease of each claim the story makes, the shortest board.mdx allows,
 * and of its renew; a lease one second shorter, which the CLI refuses.
 */
const LEASE = "30s";
const RENEWED = "1m";
const TOO_SHORT = "29s";

/** How long the story waits past a lease's end for the task to read `ready`. */
const LAPSE_WAIT_MS = 45_000;
const POLL_MS = 1000;

/** `board tasks <verb> …` arguments. @param {string} verb @param {ReadonlyArray<string>} rest */
const tasks = (verb, ...rest) => ["board", "tasks", verb, ...rest];

/** The task fields the record keeps. @param {unknown} task @returns {Task} */
const keptOf = (task) => {
  const { claim, id, revision, state } =
    /** @type {Record<string, unknown>} */ (task ?? {});
  return { claim, id, revision, state };
};

/**
 * The exit code of `maia --json <arguments>`, and the error code it printed
 * or the task the Node answered, without the claim token; `input` goes to
 * its standard input.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_ @param {string} [input]
 * @returns {Promise<Step>}
 */
const stepOf = async (fixture, arguments_, input) => {
  const { code, stderr, stdout } = await runProgram(
    fixture,
    ["maia", "--json", ...arguments_],
    input === undefined ? {} : { input },
  );
  try {
    const body = JSON.parse(stdout.trim() === "" ? stderr : stdout);
    const error = at(body, ["error", "code"]);
    if (typeof error === "string") return { code, error };
    return { code, task: keptOf(at(body, ["result", "result", "task"])) };
  } catch {
    return { code };
  }
};

/**
 * A claim on the story's lease, of the task `target` names or of the next
 * ready one: its step and its token.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} target
 * @returns {Promise<Claimed>}
 */
const claimed = async (fixture, target) => {
  const answer = await cli(
    fixture,
    tasks("claim", ...target, "--lease", LEASE),
  );
  return {
    step: { code: 0, task: keptOf(answer.task) },
    token: textAt(answer, ["claimToken"]),
  };
};

/**
 * A change to `task` that names its claim, at `revision`: the token goes
 * on standard input.
 * @param {Guarded} fixture @param {Readonly<{ change: ReadonlyArray<string>; revision: string; token: string }>} settle
 */
const settled = (fixture, { change, revision, token }) =>
  stepOf(
    fixture,
    [...change, "--expected-revision", revision, "--claim-token-stdin"],
    `${token}\n`,
  );

/** `board tasks show` of `task`. @param {Guarded} fixture @param {string} task */
const shown = (fixture, task) => stepOf(fixture, tasks("show", task));

/**
 * Polls `task` until it reads `ready` or the wait ends; resolves with the
 * last read. @param {Guarded} fixture @param {string} task @param {number} deadline
 * @returns {Promise<Step>}
 */
const lapsed = async (fixture, task, deadline) => {
  const read = await shown(fixture, task);
  if (read.task?.state === "ready" || Date.now() >= deadline) return read;
  await sleep(POLL_MS);
  return lapsed(fixture, task, deadline);
};

/**
 * The three tasks: a low one, an urgent one and one that needs the urgent
 * one. @param {Guarded} fixture @param {string} workspace
 */
const created = async (fixture, workspace) => {
  /** @param {ReadonlyArray<string>} options */
  const create = async (...options) =>
    textAt(
      await cli(
        fixture,
        tasks("create", "--workspace", workspace, "--path", PATH, ...options),
      ),
      ["task", "id"],
    );
  const low = await create("--text", "Write the notes.", "--priority", "low");
  const urgent = await create(
    "--text",
    "Fix the login.",
    "--priority",
    "urgent",
  );
  const needing = await create("--text", "Deploy the fix.", "--needs", urgent);
  return { low, needing, urgent };
};

/**
 * The urgent task: the next-ready claim takes it; the Node refuses a
 * second claim and a stale change; a renew and a complete settle it.
 * @param {Guarded} fixture @param {string} workspace
 */
const urgentSettled = async (fixture, workspace) => {
  const next = await claimed(fixture, [
    "--workspace",
    workspace,
    "--path",
    PATH,
  ]);
  const task = String(next.step.task?.id);
  const again = await stepOf(
    fixture,
    tasks("claim", task, "--expected-revision", "2"),
  );
  const stale = await stepOf(
    fixture,
    tasks("update", task, "--priority", "high", "--expected-revision", "1"),
  );
  const renewed = await settled(fixture, {
    change: tasks("renew", task, "--lease", RENEWED),
    revision: "2",
    token: next.token,
  });
  const completed = await settled(fixture, {
    change: tasks("complete", task, "--result", "Fixed in the story."),
    revision: "3",
    token: next.token,
  });
  return { again, claimedNext: next.step, completed, renewed, stale };
};

/**
 * The task that needed the urgent one: it reads `ready` once that one
 * completed; a claim and a release, then a complete with the released
 * token. @param {Guarded} fixture @param {string} task
 */
const releasedAndLost = async (fixture, task) => {
  const readied = await shown(fixture, task);
  const { step, token } = await claimed(fixture, [
    task,
    "--expected-revision",
    "2",
  ]);
  const released = await settled(fixture, {
    change: tasks("release", task),
    revision: "3",
    token,
  });
  const lost = await settled(fixture, {
    change: tasks("complete", task),
    revision: "4",
    token,
  });
  return { claimed: step, lost, readied, released };
};

/**
 * The low task: a claim on a lease under the shortest one, then a claim
 * whose lease runs out, the task read once it reads `ready`, and a
 * complete with the lapsed token.
 * @param {Guarded} fixture @param {string} task
 */
const lapsedAndLost = async (fixture, task) => {
  const tooShort = await stepOf(
    fixture,
    tasks("claim", task, "--expected-revision", "1", "--lease", TOO_SHORT),
  );
  const { step, token } = await claimed(fixture, [
    task,
    "--expected-revision",
    "1",
  ]);
  const readied = await lapsed(fixture, task, Date.now() + LAPSE_WAIT_MS);
  const lost = await settled(fixture, {
    change: tasks("complete", task),
    revision: "2",
    token,
  });
  return { claimed: step, lost, readied, tooShort };
};

/**
 * The completed urgent task, reopened and then cancelled.
 * @param {Guarded} fixture @param {string} task
 */
const reopenedAndCancelled = async (fixture, task) => {
  const reopened = await stepOf(
    fixture,
    tasks("reopen", task, "--expected-revision", "4"),
  );
  const cancelled = await stepOf(
    fixture,
    tasks("cancel", task, "--expected-revision", "5"),
  );
  return { cancelled, reopened };
};

/** The set-up Project's Workspace. @param {Ready} ready */
const workspaceOf = async (ready) =>
  textAt(
    await cli(ready.fixture, ["workspace", "list", "--project", ready.project]),
    ["items", "0", "id"],
  );

/**
 * One run on a set-up Node: what each step answered, in the order the
 * story took them. @param {Ready} ready
 */
const ran = async (ready) => {
  const { fixture } = ready;
  const workspace = await workspaceOf(ready);
  const made = await created(fixture, workspace);
  const urgent = await urgentSettled(fixture, workspace);
  const needing = await releasedAndLost(fixture, made.needing);
  const low = await lapsedAndLost(fixture, made.low);
  const ended = await reopenedAndCancelled(fixture, made.urgent);
  return {
    low,
    needing,
    tasks: made,
    urgent: { ...urgent, ...ended },
    workspace,
  };
};

/**
 * The board-lifecycle KPI: each run on its own fresh root. The clock
 * (`board-lifecycle`) runs from the Workspace's read to the verifier's
 * pass; the verifier reads the run's record (`MAIA_BENCH_EXPECTED`) and
 * the Workspace's tasks.
 */
export const boardLifecycle = verifiedKpi({
  act: async (/** @type {Ready} */ ready) => {
    const path = join(ready.fixture.root, "board-lifecycle-run.json");
    await writeFile(path, JSON.stringify(await ran(ready)), { mode: 0o600 });
    return { ["MAIA_BENCH_EXPECTED"]: path };
  },
  note: "three board tasks under one path, low, urgent and one that needs the urgent one: the next-ready claim takes the urgent one on a 30-second lease, the Node refuses a second claim and a stale change, a renew and a complete settle it and the needing task reads ready; the story claims and releases that task and the Node refuses a complete with the released token; the CLI refuses a 29-second lease, the low task's 30-second lease runs out, it reads ready and the Node refuses a complete with the lapsed token; the story reopens and cancels the urgent one. The verifier checks each step and the Workspace's tasks",
  series: "board-lifecycle",
  story: "board-lifecycle",
});
