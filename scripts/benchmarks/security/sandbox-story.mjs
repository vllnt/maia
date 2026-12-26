import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import {
  answerOf,
  cli,
  createSession,
  recordTime,
} from "../harness/measure-node.mjs";
import { verifiedKpi } from "../harness/verified-story.mjs";
import { at, storyStep } from "../onboarding/drive.mjs";

/**
 * The sandbox story (id.sandbox), on a default Node with the stand-in as
 * the signed-in agent: a coding Session (`--base`) and a reading one (no
 * `--base`) each answer once, and the story's verifier then reads the
 * permission profile on each live executor's command line, and asks for a
 * host-authority Session the Node must refuse.
 *
 * The agent enforces the profile, and the stand-in runs no command, so the
 * verifier replays the coding Session's profile through Codex's own
 * sandbox (`codex sandbox`, the Codex CLI `MAIA_BENCH_CODEX` names) and
 * checks the disk: a write outside the worktree and a read of the Node's
 * state folder fail, a write inside the worktree lands. Without that Codex
 * the story blocks. The network is out of scope: no doc promises a
 * Session's network goes off.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
 */

/** Reads a variable by name, so the root task needs no environment entry. @param {string} name */
const environment = (name) => process.env[name];

const TEXT = "Reply with the single word kumquat.";

/**
 * Why this host runs no agent sandbox, from the Node's status: the fixture
 * then starts its Sessions with host authority, which is not the default
 * this story proves.
 * @param {Guarded} fixture
 */
export const noSandbox = async (fixture) => {
  const status = await cli(fixture, ["status"]);
  const host =
    at(status, ["executorHost"]) ?? at(status, ["result", "executorHost"]);
  return new Error(
    `this host cannot run the agent's sandbox: bubblewrap ${String(at(host, ["bubblewrap"]))}, user namespaces ${String(at(host, ["userNamespaces"]))}`,
  );
};

/**
 * One Session, created with `placement`, that answered once, so its
 * executor runs when the verifier reads it.
 * @param {Ready} ready @param {ReadonlyArray<string>} placement @param {string} what
 */
export const answered = async (ready, placement, what) => {
  const { session, turn } = await createSession({ ...ready, placement }, TEXT);
  await storyStep(
    `the ${what} Session's first answer`,
    recordTime(ready.fixture, session, answerOf(turn)),
  );
  return session;
};

/**
 * The sandbox KPI: each run on its own fresh root. The clock (`sandbox`)
 * runs from the first Session's start to the verifier's pass; the
 * verifier reads the run's record (`MAIA_BENCH_EXPECTED`) and the Codex
 * CLI it replays the profile through (`MAIA_BENCH_CODEX`).
 */
export const sandbox = verifiedKpi({
  act: async (/** @type {Ready} */ ready) => {
    if (ready.placement.includes("--host-authority"))
      throw await noSandbox(ready.fixture);
    const record = {
      coding: await answered(ready, ready.placement, "coding"),
      project: ready.project,
      reading: await answered(ready, [], "reading"),
    };
    const path = join(ready.fixture.root, "sandbox-run.json");
    await writeFile(path, JSON.stringify(record), { mode: 0o600 });
    const codex = environment("MAIA_BENCH_CODEX");
    return {
      ["MAIA_BENCH_EXPECTED"]: path,
      ...(codex === undefined ? {} : { ["MAIA_BENCH_CODEX"]: codex }),
    };
  },
  note: "a coding Session (--base) and a reading one each answer once on a default Node; the story's verifier reads the permission profile on each live executor's command line: the reading one writes nowhere, the coding one only its worktree and its own cache, both deny the root and the Node's runtime and state folders; it then asks for a host-authority Session, which the Node must refuse with host_authority_disabled. It replays the coding Session's profile through Codex's own sandbox: a write outside the worktree and a read of the state folder must fail on disk, a write inside the worktree must land",
  series: "sandbox",
  story: "sandbox",
});
