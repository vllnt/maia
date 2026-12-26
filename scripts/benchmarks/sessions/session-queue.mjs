import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  answerOf,
  cli,
  createSession,
  recordTime,
  runProgram,
  stopSession,
} from "../harness/measure-node.mjs";
import { verifiedKpi } from "../harness/verified-story.mjs";
import { lastJson } from "../networking/reach-probe.mjs";
import { at, storyStep } from "../onboarding/drive.mjs";

/**
 * The session-queue story's runner (sess.steer), on a default Node with
 * the stand-in as the signed-in agent, as session-messages.mdx describes.
 * A Session holds its first turn running (`Hold:`). The runner
 *
 * - sends one message with no mode and one with `--queue`, and lists the
 *   queue;
 * - edits the second at its revision, then again at the old revision;
 * - cancels the first, promotes the second (the running turn takes it),
 *   then promotes, cancels and edits it again once it left the queue;
 * - holds a new turn and sends a message with a file `--now`, which never
 *   steers;
 * - stops the Session and sends to it twice with one command ID, then
 *   once at the revision it read before the stop;
 * - sends `--now` to the idle Session.
 *
 * It records each command's exit code, and its error's code and message
 * or its answer; the story's verifier judges the record
 * (`MAIA_BENCH_EXPECTED`) and asks the Node for the turns, the queue and
 * the Session's events.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
 * @typedef {Readonly<Record<string, unknown>>} Answer the Node's answer to a command
 * @typedef {Readonly<{ code?: unknown; exit: number | null; message?: unknown; result?: Answer }>} Outcome what a command printed: its exit code, and its error's code and message or its answer
 * @typedef {Readonly<{ name: string; outcome: Outcome }>} Step
 * @typedef {Readonly<{ fixture: Guarded; session: string; steps: Step[] }>} Story the Session the story runs on, and the steps it recorded
 */

const STORY = "session-queue";

/** The texts the story sends, by step. */
const TEXTS = /** @type {const} */ ({
  edited: "Then run the fast lint.",
  first: "Then run the tests.",
  held: "Hold: keep working until steered.",
  heldAgain: "Hold: keep working on the second task.",
  idle: "What is left to do?",
  queued: "Then run the lint.",
  stopped: "Pick the work up again.",
  withFile: "Use the attached drawing instead.",
});

/** The command ID the story repeats on the stopped Session. */
const REPEATED = "session-queue-resume";

/** A one-pixel drawing, a file type every executor with attachments takes. */
const DRAWING =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';

/**
 * `maia --json <arguments>` on the fixture, with `input` on its standard
 * input: its exit code, and its error's code and message or its answer.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_ @param {string} [input]
 * @returns {Promise<Outcome>}
 */
const outcomeOf = async (fixture, arguments_, input) => {
  const { code, stderr, stdout } = await runProgram(
    fixture,
    ["maia", "--json", ...arguments_],
    input === undefined ? {} : { input },
  );
  const body =
    /** @type {Record<string, unknown> | undefined} */ (
      lastJson(stdout.trim() === "" ? stderr : stdout)
    ) ?? {};
  const error = /** @type {Record<string, unknown> | undefined} */ (body.error);
  if (error !== undefined)
    return { code: error.code, exit: code, message: error.message };
  const answer = /** @type {{ result?: Answer } | undefined} */ (body.result);
  return { exit: code, result: answer?.result ?? {} };
};

/** A step's answer field as text. @param {Outcome} outcome @param {string} field */
const fieldOf = (outcome, field) => String(at(outcome.result, [field]));

/**
 * One command of the story, recorded by name.
 * @param {Story} story @param {string} name @param {Readonly<{ argv: ReadonlyArray<string>; input?: string }>} command
 */
const step = async ({ fixture, steps }, name, { argv, input }) => {
  const outcome = await outcomeOf(fixture, argv, input);
  steps.push({ name, outcome });
  return outcome;
};

/** `session turn send` of `text` with `options`. @param {Story} story @param {string} name @param {Readonly<{ options?: ReadonlyArray<string>; text: string }>} message */
const send = (story, name, { options = [], text }) =>
  step(story, name, {
    argv: [
      "session",
      "turn",
      "send",
      "--session",
      story.session,
      "--prompt-stdin",
      ...options,
    ],
    input: text,
  });

/**
 * `session turn queue <verb>` on a turn at a revision, with `text` for an
 * edit.
 * @param {Story} story @param {string} name @param {Readonly<{ revision: string; text?: string; turn: string; verb: string }>} command
 */
const queued = (story, name, { revision, text, turn, verb }) =>
  step(story, name, {
    argv: [
      "session",
      "turn",
      "queue",
      verb,
      turn,
      "--expected-turn-revision",
      revision,
      ...(text === undefined ? [] : ["--prompt-stdin"]),
    ],
    ...(text === undefined ? {} : { input: text }),
  });

/** `session turn queue list`. @param {Story} story @param {string} name */
const list = (story, name) =>
  step(story, name, {
    argv: ["session", "turn", "queue", "list", "--session", story.session],
  });

/** Waits for a record of the Session that `matches`. @param {Story} story @param {string} what @param {(record: unknown) => boolean} matches */
const seen = ({ fixture, session }, what, matches) =>
  storyStep(what, recordTime(fixture, session, matches));

/** A turn's first record: the turn runs. @param {string} turn */
const started = (turn) => (/** @type {unknown} */ record) =>
  at(record, ["turnId"]) === turn;

/** A field the Node shows, as text. @param {Story} story @param {ReadonlyArray<string>} argv @param {ReadonlyArray<string>} path */
const shownAt = async ({ fixture }, argv, path) =>
  String(at(await cli(fixture, argv), path));

/** A queued turn's revision in a list. @param {Outcome} listed @param {string} turn */
const revisionIn = (listed, turn) =>
  String(
    at(
      /** @type {ReadonlyArray<unknown>} */ (
        at(listed.result, ["queue"]) ?? []
      ).find((item) => at(item, ["id"]) === turn),
      ["revision"],
    ),
  );

/**
 * Two messages behind the held turn, the list, an edit of the second at
 * its revision and again at the old one, a cancel of the first, and the
 * list after it; resolves with the second message and its revision.
 * @param {Story} story
 */
const queueSteps = async (story) => {
  const first = await send(story, "send with no mode", { text: TEXTS.first });
  const second = await send(story, "send with --queue", {
    options: ["--queue"],
    text: TEXTS.queued,
  });
  const listed = await list(story, "queue list");
  const [a, b] = [fieldOf(first, "turnId"), fieldOf(second, "turnId")];
  const edit = { revision: revisionIn(listed, b), turn: b, verb: "edit" };
  const edited = await queued(story, "edit", { ...edit, text: TEXTS.edited });
  await queued(story, "edit at the old revision", {
    ...edit,
    text: TEXTS.queued,
  });
  const cancel = { revision: revisionIn(listed, a), turn: a, verb: "cancel" };
  await queued(story, "cancel", cancel);
  await list(story, "queue list after the cancel");
  return { revision: fieldOf(edited, "revision"), turn: b };
};

/**
 * The promote the held turn takes, its answer, then a promote, a cancel
 * and an edit once the message left the queue.
 * @param {Story} story @param {Readonly<{ revision: string; turn: string }>} message
 */
const promoteSteps = async (story, { revision, turn }) => {
  await queued(story, "promote", { revision, turn, verb: "promote" });
  await seen(
    story,
    "the answer to the promoted message",
    answerOf(undefined, (text) => text.startsWith(`Steered: ${TEXTS.edited}`)),
  );
  const now = await shownAt(
    story,
    ["session", "turn", "show", turn],
    ["turn", "revision"],
  );
  const late = { revision: now, turn };
  await queued(story, "promote again", { ...late, verb: "promote" });
  await queued(story, "cancel after it left the queue", {
    ...late,
    verb: "cancel",
  });
  await queued(story, "edit after it left the queue", {
    ...late,
    text: TEXTS.queued,
    verb: "edit",
  });
};

/**
 * A new held turn, and a message with a file sent `--now`, which
 * interrupts that turn and runs next.
 * @param {Story} story
 */
const fileSteps = async (story) => {
  const held = await send(story, "send a new held turn", {
    text: TEXTS.heldAgain,
  });
  await seen(story, "the second held turn", started(fieldOf(held, "turnId")));
  const drawing = join(story.fixture.root, "drawing.svg");
  await writeFile(drawing, DRAWING, { mode: 0o600 });
  const sent = await send(story, "send --now with a file", {
    options: ["--now", "--attach", drawing],
    text: TEXTS.withFile,
  });
  await seen(
    story,
    "the answer to the message with a file",
    answerOf(fieldOf(sent, "turnId")),
  );
};

/**
 * The stopped Session: a send twice with one command ID at the revision
 * read after the stop, and a send at the revision read before it.
 * @param {Story} story
 */
const stoppedSteps = async (story) => {
  const revision = ["session", "revision"];
  const show = ["session", "show", story.session];
  const before = await shownAt(story, show, revision);
  await stopSession(story.fixture, story.session);
  const after = await shownAt(story, show, revision);
  const once = {
    options: ["--command-id", REPEATED, "--expected-revision", after],
    text: TEXTS.stopped,
  };
  const resumed = await send(story, "send to the stopped Session", once);
  await send(story, "send to the stopped Session again", once);
  await send(story, "send at the revision before the stop", {
    ...once,
    options: [
      "--command-id",
      `${REPEATED}-stale`,
      "--expected-revision",
      before,
    ],
  });
  await seen(
    story,
    "the answer after the resume",
    answerOf(fieldOf(resumed, "turnId")),
  );
};

/** A `--now` send to the idle Session, and its answer. @param {Story} story */
const idleStep = async (story) => {
  const idle = await send(story, "send --now to the idle Session", {
    options: ["--now"],
    text: TEXTS.idle,
  });
  await seen(
    story,
    "the answer to the idle send",
    answerOf(fieldOf(idle, "turnId")),
  );
};

/**
 * The session-queue KPI: each run on its own fresh root. The clock
 * (`session-queue`) runs from the Session's create to the verifier's pass;
 * the verifier reads the run's record (`MAIA_BENCH_EXPECTED`).
 */
export const sessionQueue = verifiedKpi({
  act: async (/** @type {Ready} */ ready) => {
    const { fixture } = ready;
    const { session, turn } = await createSession(ready, TEXTS.held);
    /** @type {Story} */
    const story = { fixture, session, steps: [] };
    await seen(story, "the held turn", started(turn));
    await promoteSteps(story, await queueSteps(story));
    await fileSteps(story);
    await stoppedSteps(story);
    await idleStep(story);
    const path = join(fixture.root, `${STORY}-run.json`);
    await writeFile(
      path,
      JSON.stringify({ held: turn, session, steps: story.steps }),
      { mode: 0o600 },
    );
    return { ["MAIA_BENCH_EXPECTED"]: path };
  },
  note: "a Session holds its turn running; the story queues two messages, lists, edits, cancels and promotes them, sends a file now, sends to the stopped Session twice with one command ID and once at a stale revision, and sends now to the idle Session; the verifier checks each step and asks the Node for the turns, the queue and the Session's events",
  series: STORY,
  story: STORY,
});
