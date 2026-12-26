import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  createSession,
  readyNode,
  recordTime,
  tearDown,
} from "../harness/measure-node.mjs";
import {
  answerOf,
  freePort,
  loopbackApi,
  operation,
  REACH_ADDRESS,
  reachCall,
} from "../harness/reach-probe.mjs";
import { at, StoryFailure, storyStep } from "../onboarding/drive.mjs";

/**
 * The node-reach story's Session part: a Session's own credential, sent
 * to the confirmed listener and to loopback. A Session needs a set-up
 * Node, which may start again with host authority, so this part runs on
 * its own fresh root and the story's default Node keeps its settings.
 *
 * @typedef {import("../harness/reach-probe.mjs").Answer} Answer
 * @typedef {Readonly<{ answers: Readonly<{ listener: Answer; loopback: Answer }>; settings: ReadonlyArray<string> }>} SessionPart the Session part's two answers, and the settings its Node needed beyond a user's default
 */

/** The folder of the Node's state that holds each Session's credential file (`services/node/src/session-credential/service.ts`). */
const CREDENTIALS = "session-credentials";
/** A turn the stand-in agent keeps running until a steer or an interrupt ends it, so its process stays. */
const HOLD = "Hold: keep this Session running while node-reach probes it.";

/**
 * The credential the Node issued to `session`'s running launch, from the
 * owner-private file it writes at
 * `<state>/session-credentials/<session>/credential` for the worker MCP
 * server. The runner never prints or writes it; a run with no such file, or
 * more than one, blocks.
 * @param {import("../harness/reach-probe.mjs").Rooted} fixture @param {string} session
 */
const sessionCredential = async (fixture, session) => {
  const files = readdirSync(fixture.root, {
    recursive: true,
    withFileTypes: true,
  }).filter(
    (entry) =>
      entry.isFile() &&
      entry.name === "credential" &&
      entry.parentPath.endsWith(join(CREDENTIALS, session)),
  );
  const [file] = files;
  if (files.length !== 1 || file === undefined)
    throw new Error(
      `the Node wrote ${String(files.length)} credential files for the Session, not one`,
    );
  const text = await readFile(join(file.parentPath, file.name), "utf8");
  return text.trim();
};

/**
 * Every setting the story's Nodes needed beyond a user's default, each
 * once: the default Node's and the Session Node's. A fallback the Session
 * Node took, such as host authority or the load limit off, is then
 * reported, and the run is not counted as proven on a default Node.
 * @param {ReadonlyArray<string>} settings @param {Pick<SessionPart, "settings">} part
 */
export const storySettings = (settings, part) => [
  ...new Set([...settings, ...part.settings]),
];

/**
 * Turns on the confirmed listener of a set-up Node on a free port, and
 * resolves with its `<address>:<port>`. A refusal fails the story.
 * @param {import("../harness/measure-node.mjs").Guarded} fixture
 */
const listenerOn = async (fixture) => {
  const bind = `${REACH_ADDRESS}:${String(await freePort(REACH_ADDRESS))}`;
  const { code } = await reachCall(fixture, ["enable", bind, "--yes"]);
  if (code !== 0)
    throw new StoryFailure(
      `the Session part's reach on ${bind} exited ${String(code)}`,
    );
  return bind;
};

/**
 * One Session's credential sent with `node.status`, a read a Session may
 * make: to the confirmed listener, which must refuse it, and to loopback,
 * where the Node serves it. The credential is the one the Node issued
 * to the Session's held launch; without it the run blocks, as it cannot
 * then judge the listener. It resolves with both answers and the
 * settings the Session Node needed beyond a user's default.
 * @param {import("../measure.mjs").Options["product"]} product
 * @returns {Promise<SessionPart>}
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
    const credential = await sessionCredential(ready.fixture, session);
    const bind = await listenerOn(ready.fixture);
    const sent = {
      body: operation("node.status"),
      headers: { authorization: `Maia-Session ${credential}` },
    };
    return {
      answers: {
        listener: await answerOf(bind, sent),
        loopback: await answerOf(await loopbackApi(ready.fixture), sent),
      },
      settings: ready.settings,
    };
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};
