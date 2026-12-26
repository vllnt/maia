import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  answerOf,
  cli,
  createSession,
  recordTime,
  sendTurn,
  stopSession,
} from "../harness/measure-node.mjs";
import { verifiedKpi } from "../harness/verified-story.mjs";
import { at, storyStep } from "../onboarding/drive.mjs";
import { noSandbox } from "../security/sandbox-story.mjs";

/**
 * The fork story (sess.fork), on a default Node with the stand-in as the
 * signed-in agent. A reading Session takes three turns. The story forks it
 * after its second turn and asks the fork a question, then forks it again
 * to rerun that second turn with edited text, then sends the source a new
 * turn. The story also asks a coding Session (`--base`) with two turns to
 * fork at its first, which the docs refuse. The verifier checks what the
 * Node recorded for each fork, not what an agent recalls.
 *
 * A fixture's agent account runs two Sessions at once, so the story stops
 * each fork before it starts the next Session.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
 */

/** The source Session's three turns, oldest first. */
const PROMPTS = [
  "Remember the codeword marigold.",
  "Remember the word bravo.",
  "Remember the word charlie.",
];
/** The first fork's message. */
const ASK = "Which codeword were you told?";
/** The rerun fork's edited text for the second turn. */
const EDIT = "Remember the word zulu.";
/** The source's turn after both forks. */
const AGAIN = "Are you still there?";

/**
 * Waits for a Session's answer to a turn, or to its newest turn.
 * @param {Guarded} fixture @param {string} session @param {Readonly<{ turn?: string; what: string }>} awaited
 */
const answered = (fixture, session, { turn, what }) =>
  storyStep(what, recordTime(fixture, session, answerOf(turn)));

/**
 * What the Node holds for the source Session: its revision, its newest
 * turn and its history.
 * @param {Guarded} fixture @param {string} session
 */
const snapshot = async (fixture, session) => {
  const shown = at(await cli(fixture, ["session", "show", session]), [
    "session",
  ]);
  const history = await cli(fixture, ["session", "history", "read", session]);
  return {
    latestTurnId: String(at(shown, ["latestTurnId"])),
    messages: /** @type {ReadonlyArray<{ role: string; text: string }>} */ (
      at(history, ["messages"]) ?? []
    ).map(({ role, text }) => ({ role, text })),
    revision: String(at(shown, ["revision"])),
  };
};

/**
 * A fork of `source` with the `maia session fork` arguments `how`;
 * resolves with the new Session's ID.
 * @param {Guarded} fixture @param {string} source @param {ReadonlyArray<string>} how
 */
const forked = async (fixture, source, how) =>
  String(
    at(await cli(fixture, ["session", "fork", source, ...how, "--yes"]), [
      "sessionId",
    ]),
  );

/**
 * A Session that took `prompts` in order, each answered; resolves with its
 * ID and turns.
 * @param {Ready} ready @param {ReadonlyArray<string>} placement @param {ReadonlyArray<string>} prompts
 */
const told = async (ready, placement, [first = "", ...rest]) => {
  const { fixture } = ready;
  const created = await createSession({ ...ready, placement }, first);
  const what = "the Session's answer";
  await answered(fixture, created.session, { turn: created.turn, what });
  const turns = await rest.reduce(
    async (/** @type {Promise<string[]>} */ previous, text) => {
      const done = await previous;
      const turn = await sendTurn(fixture, created.session, { text });
      await answered(fixture, created.session, { turn, what });
      return [...done, turn];
    },
    Promise.resolve([created.turn]),
  );
  return { session: created.session, turns };
};

/**
 * The two forks after the source's second turn, each stopped once it
 * answered: one asked a question, one that reran the turn with an edit.
 * @param {Guarded} fixture @param {string} source @param {string} turn
 */
const forksAt = async (fixture, source, turn) => {
  const fork = await forked(fixture, source, ["--turn", turn]);
  const asked = await sendTurn(fixture, fork, { text: ASK });
  await answered(fixture, fork, { turn: asked, what: "the fork's answer" });
  await stopSession(fixture, fork);
  const rerun = await forked(fixture, source, [
    "--turn",
    turn,
    "--rerun",
    "--text",
    EDIT,
  ]);
  await answered(fixture, rerun, { what: "the rerun fork's answer" });
  await stopSession(fixture, rerun);
  return { fork, rerun };
};

/**
 * The reading Session's three turns, the two forks after its second turn,
 * and its answer to a new turn after them.
 * @param {Ready} ready
 */
const readingForks = async (ready) => {
  const { fixture } = ready;
  const { session: source, turns } = await told(ready, [], PROMPTS);
  const before = await snapshot(fixture, source);
  const forks = await forksAt(fixture, source, String(turns[1]));
  const afterForks = await snapshot(fixture, source);
  const again = await sendTurn(fixture, source, { text: AGAIN });
  await answered(fixture, source, {
    turn: again,
    what: "the source's answer after the forks",
  });
  await stopSession(fixture, source);
  return { ...forks, afterForks, before, source, turns };
};

/**
 * A coding Session with two turns and its fork at the first, which the
 * Node must refuse: the refusal, or "accepted".
 * @param {Ready} ready
 */
const codingFork = async (ready) => {
  const { session, turns } = await told(
    ready,
    ready.placement,
    PROMPTS.slice(0, 2),
  );
  const refusal = await forked(ready.fixture, session, [
    "--turn",
    String(turns[0]),
  ]).then(() => "accepted", String);
  return { coding: session, refusal };
};

/**
 * The fork KPI: each run on its own fresh root. The clock (`fork`) runs
 * from the source's create to the verifier's pass; the verifier reads the
 * run's record (`MAIA_BENCH_EXPECTED`).
 */
export const fork = verifiedKpi({
  act: async (/** @type {Ready} */ ready) => {
    if (ready.placement.includes("--host-authority"))
      throw await noSandbox(ready.fixture);
    const reading = await readingForks(ready);
    const coding = await codingFork(ready);
    const path = join(ready.fixture.root, "fork-run.json");
    await writeFile(path, JSON.stringify({ ...reading, ...coding }), {
      mode: 0o600,
    });
    return { ["MAIA_BENCH_EXPECTED"]: path };
  },
  note: "a reading Session takes three turns; the story forks it after the second and asks the fork a question, forks it again to rerun the second turn with edited text, then sends the source a new turn; a coding Session is asked to fork at an older turn. The verifier checks each fork's first message holds the source's turns up to the fork and nothing after, names the source, and the source stayed unchanged and answers again; the coding fork is refused",
  series: "fork",
  story: "fork",
});
