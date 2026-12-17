import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): the
 * Workspace, its three tasks (low, urgent, and one that needs the urgent
 * one) and, for each step, the exit code and the error code it printed or
 * the task the Node answered: its claim, state and revision. The verifier
 * checks each step did what getting-started/board.mdx promises, and reads
 * the Workspace's tasks from the Node.
 * @typedef {Readonly<{ binding?: unknown; claimedAt?: unknown; leaseExpiresAt?: unknown }>} Claim
 * @typedef {Readonly<{ claim?: Claim; id?: unknown; revision?: unknown; state?: unknown }>} Task
 * @typedef {Readonly<{ code?: unknown; error?: unknown; task?: Task }>} Step
 * @typedef {Readonly<{ low?: unknown; needing?: unknown; urgent?: unknown }>} Made
 * @typedef {Readonly<Record<string, Step | undefined>>} Steps
 * @typedef {Readonly<{ low?: Steps; needing?: Steps; tasks?: Made; urgent?: Steps; workspace?: unknown }>} Run
 * @typedef {Readonly<{ low: string; needing: string; urgent: string }>} Ids
 */

/** The exit code of a refusal the Node made. */
const REFUSED_EXIT = 70;

/** The story's lease and renew, in milliseconds. */
const LEASE_MS = 30_000;

/** The runner's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no board tasks");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** A value as JSON text, for a reason. @param {unknown} value */
const shown = (value) => JSON.stringify(value) ?? "nothing";

/** The three tasks, distinct. @param {Made | undefined} made @returns {Ids} */
const idsOf = (made) => {
  const { low, needing, urgent } = made ?? {};
  const all = [low, needing, urgent];
  expect(
    all.every((each) => typeof each === "string") && new Set(all).size === 3,
    `the run names no three tasks: ${shown(made)}`,
  );
  return { low: String(low), needing: String(needing), urgent: String(urgent) };
};

/**
 * A step that succeeded and left `id` in `state` at `revision`, with a
 * lease claim while it reads `claimed` and none otherwise.
 * @param {Step | undefined} step @param {string} name @param {Readonly<{ id: string; revision: string; state: string }>} expected
 * @returns {Task}
 */
const checkMoved = (step, name, { id, revision, state }) => {
  const task = step?.task;
  expect(
    step?.code === 0 && task?.id === id,
    `${name} exited ${shown(step?.code)} with ${shown(step?.error ?? task?.id)}, not 0 with ${id}`,
  );
  expect(
    task.state === state && task.revision === revision,
    `${name} left ${id} ${shown(task.state)} at revision ${shown(task.revision)}, not ${state} at ${revision}`,
  );
  expect(
    (task.claim?.binding === "lease") === (state === "claimed"),
    `${name} left ${id} ${state} with the claim ${shown(task.claim)}`,
  );
  return task;
};

/** The exit code of a refusal the CLI made before it sent the call. */
const INVALID_EXIT = 64;

/** A refusal the Node made, with `error`. @param {string} error */
const byNode = (error) => ({ code: REFUSED_EXIT, error });

/**
 * A step refused with the exit code and the error `refusal` names.
 * @param {Step | undefined} step @param {string} name @param {Readonly<{ code: number; error: string }>} refusal
 */
const checkRefused = (step, name, { code, error }) => {
  expect(
    step?.code === code && step.error === error,
    `${name} exited ${shown(step?.code)} with ${shown(step?.error ?? step?.task)}, not ${String(code)} with ${error}`,
  );
};

/** How long a claim's lease runs from its claim, in milliseconds. @param {Claim | undefined} claim */
const leaseOf = (claim) =>
  Date.parse(String(claim?.leaseExpiresAt)) -
  Date.parse(String(claim?.claimedAt));

/**
 * The urgent task's claim: the next-ready claim took it on the 30-second
 * lease before the low one; the Node refused a second claim and a stale
 * change; the renew moved the lease end on.
 * @param {Steps | undefined} steps @param {Ids} ids
 */
const checkClaimed = (steps, { urgent }) => {
  const next = "the claim of the next ready task";
  const claimed = checkMoved(steps?.claimedNext, next, {
    id: urgent,
    revision: "2",
    state: "claimed",
  });
  expect(
    leaseOf(claimed.claim) === LEASE_MS,
    `the claim's lease runs ${shown(leaseOf(claimed.claim))} ms, not ${String(LEASE_MS)}`,
  );
  checkRefused(steps?.again, "a second claim", byNode("board_state_conflict"));
  checkRefused(
    steps?.stale,
    "a change at a stale revision",
    byNode("board_revision_conflict"),
  );
  const renewed = checkMoved(steps?.renewed, "the renew", {
    id: urgent,
    revision: "3",
    state: "claimed",
  });
  expect(
    Date.parse(String(renewed.claim?.leaseExpiresAt)) >
      Date.parse(String(claimed.claim?.leaseExpiresAt)),
    `the renew left the lease end at ${shown(renewed.claim?.leaseExpiresAt)}, not after ${shown(claimed.claim?.leaseExpiresAt)}`,
  );
};

/**
 * The urgent task's end: the complete settled it, then the reopen and the
 * cancel moved it on. @param {Steps | undefined} steps @param {Ids} ids
 */
const checkSettled = (steps, { urgent }) => {
  checkMoved(steps?.completed, "the complete", {
    id: urgent,
    revision: "4",
    state: "completed",
  });
  checkMoved(steps?.reopened, "the reopen", {
    id: urgent,
    revision: "5",
    state: "ready",
  });
  checkMoved(steps?.cancelled, "the cancel", {
    id: urgent,
    revision: "6",
    state: "cancelled",
  });
};

/**
 * The task that needed the urgent one: ready once that one completed;
 * claimed, released, and the released token refused.
 * @param {Steps | undefined} steps @param {Ids} ids
 */
const checkNeeding = (steps, { needing }) => {
  checkMoved(steps?.readied, "the needing task once its need completed", {
    id: needing,
    revision: "2",
    state: "ready",
  });
  checkMoved(steps?.claimed, "the claim of the needing task", {
    id: needing,
    revision: "3",
    state: "claimed",
  });
  checkMoved(steps?.released, "the release", {
    id: needing,
    revision: "4",
    state: "ready",
  });
  checkRefused(
    steps?.lost,
    "a complete with the released token",
    byNode("claim_lost"),
  );
};

/**
 * The low task: the CLI refused a lease under 30 seconds; claimed on
 * the 30-second one, ready at the same revision once its lease ran out,
 * and the lapsed token refused. @param {Steps | undefined} steps @param {Ids} ids
 */
const checkLow = (steps, { low }) => {
  checkRefused(steps?.tooShort, "a claim on a 29-second lease", {
    code: INVALID_EXIT,
    error: "invalid_argument",
  });
  checkMoved(steps?.claimed, "the claim of the low task", {
    id: low,
    revision: "2",
    state: "claimed",
  });
  checkMoved(steps?.readied, "the low task once its lease ran out", {
    id: low,
    revision: "2",
    state: "ready",
  });
  checkRefused(
    steps?.lost,
    "a complete with the lapsed token",
    byNode("claim_lost"),
  );
};

/**
 * The Workspace's tasks, as the Node lists them: the story's three, in the
 * state and at the revision its last step left each.
 * @param {unknown} workspace @param {Ids} ids
 */
const checkWorkspace = (workspace, { low, needing, urgent }) => {
  expect(typeof workspace === "string", "the runner recorded no Workspace");
  /** @type {{ items?: ReadonlyArray<Task> }} */
  const listed = /** @type {never} */ (
    read("board", "tasks", "list", "--workspace", workspace)
  );
  const held = (listed.items ?? [])
    .map(
      ({ id, revision, state }) =>
        `${String(id)} ${String(state)} ${String(revision)}`,
    )
    .toSorted();
  const left = [
    `${low} ready 2`,
    `${needing} ready 4`,
    `${urgent} cancelled 6`,
  ].toSorted();
  expect(
    shown(held) === shown(left),
    `the Workspace holds ${shown(held)}, not ${shown(left)}`,
  );
};

verify(import.meta.url, () => {
  const run = recorded();
  const ids = idsOf(run.tasks);
  checkClaimed(run.urgent, ids);
  checkSettled(run.urgent, ids);
  checkNeeding(run.needing, ids);
  checkLow(run.low, ids);
  checkWorkspace(run.workspace, ids);
});
