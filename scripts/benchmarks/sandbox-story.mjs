import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { answerOf, cli, createSession, recordTime } from "./measure-node.mjs";
import { at, storyStep } from "./onboarding-drive.mjs";
import { verifiedKpi } from "./verified-story.mjs";

/**
 * The sandbox story (id.sandbox), on a default Node with the stand-in as
 * the signed-in agent: a coding Session (`--base`) and a reading one (no
 * `--base`) each answer once, and the story's verifier then reads the
 * permission profile on each live executor's command line, and asks for a
 * host-authority Session the Node must refuse.
 *
 * The agent enforces the profile: Codex's own sandbox keeps a command from
 * writing or reading what the profile denies. The stand-in runs no
 * command, so the story shows what the Node launched the agent with, not
 * the effect on disk. The network is out of scope: no doc promises a
 * Session's network goes off.
 *
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Ready} Ready
 */

const TEXT = "Reply with the single word kumquat.";

/**
 * Why this host runs no agent sandbox, from the Node's status: the fixture
 * then starts its Sessions with host authority, which is not the default
 * this story proves.
 * @param {Guarded} fixture
 */
const noSandbox = async (fixture) => {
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
const answered = async (ready, placement, what) => {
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
 * verifier reads the run's record (`MAIA_BENCH_EXPECTED`).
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
    return { ["MAIA_BENCH_EXPECTED"]: path };
  },
  note: "a coding Session (--base) and a reading one each answer once on a default Node; the story's verifier reads the permission profile on each live executor's command line: the reading one writes nowhere, the coding one only its worktree and its own cache, both deny the root and the Node's runtime and state folders; it then asks for a host-authority Session, which the Node must refuse with host_authority_disabled. The agent enforces the profile, so the effect on disk is not shown here",
  series: "sandbox",
  story: "sandbox",
});
