import { readFileSync } from "node:fs";

import {
  createSession,
  processTree,
  readyNode,
  recordTime,
  runProgram,
  tearDown,
} from "./measure-node.mjs";
import { at, StoryFailure, storyStep } from "./onboarding-drive.mjs";
import {
  answerOf,
  freePort,
  loopbackApi,
  operation,
  REACH_ADDRESS,
} from "./reach-probe.mjs";

/**
 * The node-reach story's Session part: a Session's own credential, sent
 * to the confirmed listener and to loopback. A Session needs a set-up
 * Node, which may start again with host authority, so this part runs on
 * its own fresh root and the story's default Node keeps its settings.
 *
 * @typedef {import("./reach-probe.mjs").Answer} Answer
 */

/** The variable that carries a Session's credential into its processes. */
const CREDENTIAL = "MAIA_SESSION_CREDENTIAL=";
/** A turn the stand-in agent keeps running until a steer or an interrupt ends it, so its process stays. */
const HOLD = "Hold: keep this Session running while node-reach probes it.";

/**
 * The Session credentials the processes under the Node carry, each once,
 * from each process's environment in `/proc`. They are never printed or
 * written.
 * @param {number} pid @returns {string[]}
 */
const sessionCredentials = (pid) => [
  ...new Set(
    processTree(pid).flatMap((each) => {
      try {
        return readFileSync(`/proc/${String(each)}/environ`, "utf8")
          .split("\0")
          .filter((entry) => entry.startsWith(CREDENTIAL))
          .map((entry) => entry.slice(CREDENTIAL.length));
      } catch {
        return [];
      }
    }),
  ),
];

/**
 * Turns on the confirmed listener of a set-up Node on a free port, and
 * resolves with its `<address>:<port>`. A refusal fails the story.
 * @param {import("./measure-node.mjs").Guarded} fixture
 */
const listenerOn = async (fixture) => {
  const bind = `${REACH_ADDRESS}:${String(await freePort(REACH_ADDRESS))}`;
  const enabled = await runProgram(fixture, [
    "maia",
    "--json",
    "node",
    "reach",
    "enable",
    bind,
    "--yes",
  ]);
  if (enabled.code !== 0)
    throw new StoryFailure(
      `the Session part's reach on ${bind} exited ${String(enabled.code)}`,
    );
  return bind;
};

/**
 * One Session's credential sent with `node.status`, a read a Session may
 * make: to the confirmed listener, which must refuse it, and to loopback,
 * where the Node serves it. The run holds one Session, so its processes
 * must carry one credential and no other; any other count blocks the run,
 * which cannot then judge the listener.
 * @param {import("./measure.mjs").Options["product"]} product
 * @returns {Promise<Readonly<{ listener: Answer; loopback: Answer }>>}
 */
export const sessionOnReach = async (product) => {
  const ready = await readyNode({ product, warm: true });
  try {
    const { session, turn } = await createSession(ready, HOLD);
    await storyStep(
      "the Session's held turn starting",
      recordTime(
        ready.fixture,
        session,
        (record) => at(record, ["turnId"]) === turn,
      ),
    );
    const credentials = sessionCredentials(ready.node.pid);
    if (credentials.length !== 1)
      throw new Error(
        `the Node's processes carry ${String(credentials.length)} Session credentials, not the one Session's`,
      );
    const bind = await listenerOn(ready.fixture);
    const sent = {
      body: operation("node.status"),
      headers: { authorization: `Maia-Session ${String(credentials[0])}` },
    };
    return {
      listener: await answerOf(bind, sent),
      loopback: await answerOf(await loopbackApi(ready.fixture), sent),
    };
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};
