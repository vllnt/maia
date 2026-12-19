import { readFileSync } from "node:fs";

import {
  allEvents,
  environment,
  expect,
  read,
  sessions,
  unsupported,
  verify,
} from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): the
 * Session, its held first turn, and each command it ran, with its exit code
 * and its error's code and message, or its answer. The verifier checks each
 * step against session-messages.mdx, then asks the Node for the turns, the
 * queue, the Session's events and its resume.
 * @typedef {Readonly<Record<string, unknown>>} Answer
 * @typedef {Readonly<{ code?: unknown; exit?: unknown; message?: unknown; result?: Answer }>} Outcome
 * @typedef {Readonly<{ name?: unknown; outcome?: Outcome }>} Step
 * @typedef {Readonly<{ held?: unknown; session?: unknown; steps?: ReadonlyArray<Step> }>} Run
 * @typedef {Readonly<{ id?: unknown; inputPreview?: unknown; position?: unknown; revision?: unknown }>} Queued
 * @typedef {Readonly<{ eventType?: unknown; payload?: Readonly<{ sourceTurnId?: unknown; turnId?: unknown }> }>} Event
 * @typedef {Readonly<{ mediaType?: unknown; name?: unknown }>} Attachment
 * @typedef {Readonly<{ attachments?: ReadonlyArray<Attachment>; failureReason?: unknown; input?: Readonly<{ text?: unknown }>; responseText?: unknown; state?: unknown }>} Turn
 */

/** The steps the runner plans, in its order. */
const PLANNED = [
  "send with no mode",
  "send with --queue",
  "queue list",
  "edit",
  "edit at the old revision",
  "cancel",
  "queue list after the cancel",
  "promote",
  "promote again",
  "cancel after it left the queue",
  "edit after it left the queue",
  "send a new held turn",
  "send --now with a file",
  "send to the stopped Session",
  "send to the stopped Session again",
  "send at the revision before the stop",
  "send --now to the idle Session",
];

/** The steps the docs promise a refusal for. */
const REFUSED = new Set([
  "edit at the old revision",
  "edit after it left the queue",
  "send at the revision before the stop",
]);

/** The texts the runner sent, as the docs' examples run. */
const FIRST = "Then run the tests.";
const QUEUED = "Then run the lint.";
const EDITED = "Then run the fast lint.";

/** The command ID the runner repeated on the stopped Session. */
const REPEATED = "session-queue-resume";

/** Every turn the story sends: the held one and six messages. */
const TURNS = 7;

/** The steps whose turns run after the promote, each to its end, with the text each sent. */
const LATER = new Map([
  ["send --now to the idle Session", "What is left to do?"],
  ["send --now with a file", "Use the attached drawing instead."],
  ["send to the stopped Session", "Pick the work up again."],
]);

/** The file the runner sent with a message, and the marker the stand-in's answer gives it. */
const DRAWING = "drawing.svg";
const DRAWN = `[files: ${DRAWING}]`;

/** A revision as the Node writes one: a positive integer, as text. */
const REVISION = /^[1-9]\d*$/u;

/** The runner's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no queue steps");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** A value as JSON text, for a reason. @param {unknown} value */
const shown = (value) => JSON.stringify(value) ?? "nothing";

/**
 * Each planned step, once and in order, each that must succeed with exit
 * 0; returns each step's outcome by name.
 * @param {Run} run @returns {ReadonlyMap<string, Outcome>}
 */
const stepsOf = (run) => {
  const names = (run.steps ?? []).map(({ name }) => name);
  expect(
    shown(names) === shown(PLANNED),
    `the run took the steps ${shown(names)}, not ${shown(PLANNED)}`,
  );
  const steps = new Map(
    (run.steps ?? []).map(({ name, outcome }) => [String(name), outcome ?? {}]),
  );
  steps.forEach((outcome, name) => {
    expect(
      REFUSED.has(name) || outcome.exit === 0,
      `${name} exited ${shown(outcome.exit)} with ${shown(outcome.code ?? "no error")}`,
    );
  });
  return steps;
};

/** A step's answer. @param {ReadonlyMap<string, Outcome>} steps @param {string} name @returns {Answer} */
const answerOf = (steps, name) => steps.get(name)?.result ?? {};

/** A step the Node refused, with its code. @param {ReadonlyMap<string, Outcome>} steps @param {string} name @param {string} code */
const checkRefused = (steps, name, code) => {
  const outcome = steps.get(name);
  expect(
    outcome?.exit !== 0 && outcome?.code === code,
    `${name} exited ${shown(outcome?.exit)} with ${shown(outcome?.code ?? "no error")}, not a refusal with ${code}`,
  );
};

/** A queue list as the runner read it. @param {Answer} listed @returns {ReadonlyArray<Queued>} */
const queueOf = (listed) =>
  /** @type {ReadonlyArray<Queued>} */ (listed.queue ?? []);

/**
 * Two sends with no mode and with `--queue` wait behind the running turn,
 * and the list shows the running turn, then each in send order.
 * @param {ReadonlyMap<string, Outcome>} steps @param {unknown} held
 */
const checkQueued = (steps, held) => {
  const sent = ["send with no mode", "send with --queue"].map((name) => {
    const answer = answerOf(steps, name);
    expect(
      answer.state === "queued" && answer.path === undefined,
      `${name} answered ${shown(answer.state)} on the path ${shown(answer.path)}, not queued`,
    );
    return answer.turnId;
  });
  const listed = answerOf(steps, "queue list");
  const active = /** @type {Answer} */ (listed.activeTurn ?? {});
  expect(
    active.id === held && active.state === "running",
    `the queue list's running turn is ${shown(active.id)} ${shown(active.state)}, not the held turn ${shown(held)}`,
  );
  const queue = queueOf(listed).map(({ id, inputPreview, position }) => [
    id,
    position,
    inputPreview,
  ]);
  const expected = [
    [sent[0], 1, FIRST],
    [sent[1], 2, QUEUED],
  ];
  expect(
    shown(queue) === shown(expected),
    `the queue list reads ${shown(queue)}, not ${shown(expected)}`,
  );
  return sent;
};

/**
 * The edit keeps the message's place with its revision one up, and an
 * edit at the old revision fails; resolves with the edit's answer.
 * @param {ReadonlyMap<string, Outcome>} steps @param {unknown} second
 */
const checkEdited = (steps, second) => {
  const before = queueOf(answerOf(steps, "queue list")).find(
    ({ id }) => id === second,
  );
  const edited = answerOf(steps, "edit");
  expect(
    typeof before?.revision === "string" && REVISION.test(before.revision),
    `the queue list named the second message at revision ${shown(before?.revision)}, not a positive integer`,
  );
  expect(
    edited.turnId === second &&
      edited.state === "queued" &&
      Number(edited.revision) === Number(before?.revision) + 1,
    `the edit answered ${shown(edited.turnId)} ${shown(edited.state)} at revision ${shown(edited.revision)}, not the second message queued at ${shown(before?.revision)} plus one`,
  );
  checkRefused(steps, "edit at the old revision", "storage_conflict");
  return edited;
};

/**
 * The cancel takes the first message out, and the second keeps its place
 * with the edited text at the edit's revision.
 * @param {ReadonlyMap<string, Outcome>} steps @param {ReadonlyArray<unknown>} sent
 */
const checkCancelled = (steps, [first, second]) => {
  const edited = answerOf(steps, "edit");
  const cancelled = answerOf(steps, "cancel");
  expect(
    cancelled.turnId === first && cancelled.outcome === "cancelled",
    `the cancel answered ${shown(cancelled.turnId)} ${shown(cancelled.outcome)}, not the first message cancelled`,
  );
  const after = queueOf(answerOf(steps, "queue list after the cancel")).map(
    ({ id, inputPreview, position, revision }) => [
      id,
      position,
      inputPreview,
      revision,
    ],
  );
  const expected = [[second, 1, EDITED, edited.revision]];
  expect(
    shown(after) === shown(expected),
    `after the cancel the queue reads ${shown(after)}, not ${shown(expected)}`,
  );
};

/**
 * The promote reaches the running turn natively; once the message left
 * the queue a promote and a cancel change nothing and an edit fails.
 * @param {ReadonlyMap<string, Outcome>} steps @param {unknown} held @param {unknown} second
 */
const checkPromoted = (steps, held, second) => {
  const promoted = answerOf(steps, "promote");
  expect(
    promoted.turnId === second &&
      promoted.outcome === "promoted" &&
      promoted.path === "native" &&
      promoted.sourceTurnId === held &&
      promoted.state === "completed",
    `the promote answered ${shown(promoted.outcome)} on the path ${shown(promoted.path)} into ${shown(promoted.sourceTurnId)}, ${shown(promoted.state)}, not promoted natively into the held turn, completed`,
  );
  ["promote again", "cancel after it left the queue"].forEach((name) => {
    const answer = answerOf(steps, name);
    expect(
      answer.outcome === "already_dispatched" && answer.turnId === second,
      `${name} answered ${shown(answer.outcome)} for ${shown(answer.turnId)}, not already_dispatched for the promoted message`,
    );
  });
  checkRefused(steps, "edit after it left the queue", "turn_not_queued");
};

/** A message with a file sent now interrupts the running turn. @param {ReadonlyMap<string, Outcome>} steps */
const checkFile = (steps) => {
  const held = answerOf(steps, "send a new held turn").turnId;
  const sent = answerOf(steps, "send --now with a file");
  expect(
    sent.path === "interrupt-restart" && sent.sourceTurnId === held,
    `the send with a file took the path ${shown(sent.path)} into ${shown(sent.sourceTurnId)}, not interrupt-restart into ${shown(held)}`,
  );
};

/** An answer's receipt ID. @param {Answer} answer */
const receiptOf = (answer) =>
  /** @type {Answer | undefined} */ (answer.receipt)?.receiptId;

/**
 * A send to the stopped Session queues at once; its repeat answers the
 * same receipt and turn; a stale revision fails.
 * @param {ReadonlyMap<string, Outcome>} steps
 */
const checkStopped = (steps) => {
  const first = answerOf(steps, "send to the stopped Session");
  const again = answerOf(steps, "send to the stopped Session again");
  expect(
    first.state === "queued" && first.delivery === "new",
    `the send to the stopped Session answered ${shown(first.state)} ${shown(first.delivery)}, not a new queued turn`,
  );
  const receipt = receiptOf(first);
  expect(
    typeof receipt === "string" && receipt !== "",
    `the send to the stopped Session answered the receipt ${shown(receipt)}, not a receipt ID`,
  );
  expect(
    again.delivery === "duplicate" &&
      again.turnId === first.turnId &&
      receiptOf(again) === receiptOf(first),
    `the repeated send answered ${shown(again.delivery)} ${shown(again.turnId)} with the receipt ${shown(receiptOf(again))}, not the duplicate of ${shown(first.turnId)} with ${shown(receiptOf(first))}`,
  );
  checkRefused(
    steps,
    "send at the revision before the stop",
    "storage_conflict",
  );
};

/** A `--now` send to the idle Session starts at once, on no path. @param {ReadonlyMap<string, Outcome>} steps */
const checkIdle = (steps) => {
  const idle = answerOf(steps, "send --now to the idle Session");
  expect(
    idle.path === undefined && idle.sourceTurnId === undefined,
    `the --now send to the idle Session took the path ${shown(idle.path)}, not none`,
  );
};

/** A turn as the Node shows it. @param {unknown} id @returns {Turn} */
const turnOf = (id) =>
  /** @type {Turn} */ (
    read("session", "turn", "show", String(id), "--include-content").turn
  );

/**
 * The Node's turns: the held turn answered the promoted text and the
 * promoted message none; the cancelled message rejected.
 * @param {ReadonlyMap<string, Outcome>} steps @param {unknown} held @param {unknown} second
 */
const checkTurns = (steps, held, second) => {
  const steered = turnOf(held);
  expect(
    steered.state === "completed" &&
      steered.responseText === `Steered: ${EDITED}`,
    `the held turn reads ${shown(steered.state)} with ${shown(steered.responseText)}, not completed with the promoted text`,
  );
  const promoted = turnOf(second);
  expect(
    promoted.state === "completed" &&
      !promoted.responseText &&
      promoted.input?.text === EDITED,
    `the promoted message reads ${shown(promoted.state)} with ${shown(promoted.input?.text)} and the answer ${shown(promoted.responseText)}, not completed with the edited text and no answer`,
  );
  const cancelled = turnOf(answerOf(steps, "cancel").turnId);
  expect(
    cancelled.state === "failed" && cancelled.failureReason === "turn_rejected",
    `the cancelled message reads ${shown(cancelled.state)} ${shown(cancelled.failureReason)}, not failed as turn_rejected`,
  );
};

/**
 * A later message's turn: completed with the text sent and the stand-in's
 * answer to it, the drawing marked in the answer and attached alone when
 * the step sent it, and no file otherwise.
 * @param {string} name @param {Turn} turn @param {string} text
 */
const checkLaterTurn = (name, turn, text) => {
  const file = name === "send --now with a file";
  const answer = `Heard: ${text}${file ? ` ${DRAWN}` : ""}`;
  expect(
    turn.state === "completed" &&
      turn.input?.text === text &&
      turn.responseText === answer,
    `the turn of ${name} reads ${shown(turn.state)} with ${shown(turn.input?.text)} and the answer ${shown(turn.responseText)}, not completed with ${shown(text)} and ${shown(answer)}`,
  );
  const attached = (turn.attachments ?? []).map(({ mediaType, name: each }) => [
    each,
    mediaType,
  ]);
  const wanted = file ? [[DRAWING, "image/svg+xml"]] : [];
  expect(
    shown(attached) === shown(wanted),
    `the turn of ${name} holds the files ${shown(attached)}, not ${shown(wanted)}`,
  );
};

/** The second held turn interrupted, and each later message completed with its answer. @param {ReadonlyMap<string, Outcome>} steps */
const checkLater = (steps) => {
  const interrupted = turnOf(answerOf(steps, "send a new held turn").turnId);
  expect(
    interrupted.state === "interrupted",
    `the second held turn reads ${shown(interrupted.state)}, not interrupted`,
  );
  LATER.forEach((text, name) => {
    checkLaterTurn(name, turnOf(answerOf(steps, name).turnId), text);
  });
};

/**
 * The story's turns in the order the Session queued them: the held turn,
 * the two sent messages, the second held turn, the message with a file,
 * the send to the stopped Session and the send to the idle one.
 * @param {Run} run @param {ReadonlyMap<string, Outcome>} steps @param {ReadonlyArray<unknown>} sent
 */
const storyTurns = (run, steps, sent) => [
  run.held,
  ...sent,
  ...[
    "send a new held turn",
    "send --now with a file",
    "send to the stopped Session",
    "send --now to the idle Session",
  ].map((name) => answerOf(steps, name).turnId),
];

/**
 * The Session's events: one `turn.steered` event, of the promoted message
 * into the held turn, and a `turn.queued` event for each of the story's
 * turns, in order (`storyTurns`), naming no other.
 * @param {Run} run @param {unknown} second @param {ReadonlyArray<unknown>} turns
 */
const checkEvents = (run, second, turns) => {
  const session = sessions().find(({ id }) => id === run.session);
  expect(
    session !== undefined,
    `the Node lists no Session ${shown(run.session)}`,
  );
  const events = /** @type {ReadonlyArray<Event>} */ (
    session === undefined ? [] : allEvents(session)
  );
  const steered = events
    .filter(({ eventType }) => eventType === "turn.steered")
    .map(({ payload }) => [payload?.turnId, payload?.sourceTurnId]);
  expect(
    shown(steered) === shown([[second, run.held]]),
    `the Session's turn.steered events read ${shown(steered)}, not one of the promoted message into the held turn`,
  );
  const queued = events
    .filter(({ eventType }) => eventType === "turn.queued")
    .map(({ payload }) => payload?.turnId);
  expect(
    turns.length === TURNS &&
      turns.every((id) => typeof id === "string" && id !== "") &&
      shown(queued) === shown(turns),
    `the Session queued ${shown(queued)}, not the story's turns ${shown(turns)}`,
  );
};

/** The Node's one resume, of the story's Session, succeeded. @param {Run} run */
const checkResume = (run) => {
  const resumes = /** @type {ReadonlyArray<Answer>} */ (
    read("receipt", "list", "--method", "session.resume", "--limit", "32").items
  ).map(({ commandId, state, target }) => [
    commandId,
    state,
    /** @type {Answer | undefined} */ (target)?.id,
  ]);
  const wanted = [[`${REPEATED}.resume`, "succeeded", run.session]];
  expect(
    shown(resumes) === shown(wanted),
    `the Node holds the resumes ${shown(resumes)}, not ${shown(wanted)}`,
  );
};

/** The Node now: one resume, an empty queue and the story's Session alone. @param {Run} run */
const checkNode = (run) => {
  checkResume(run);
  const queue = read(
    "session",
    "turn",
    "queue",
    "list",
    "--session",
    String(run.session),
  );
  expect(
    queue.activeTurn === undefined && shown(queue.queue) === "[]",
    `the queue now reads ${shown(queue.activeTurn)} running and ${shown(queue.queue)} queued, not empty`,
  );
  const listed = sessions().map(({ id }) => id);
  expect(
    shown(listed) === shown([run.session]),
    `the Node lists the Sessions ${shown(listed)}, not the story's one ${shown([run.session])}`,
  );
};

verify(import.meta.url, () => {
  const run = recorded();
  const steps = stepsOf(run);
  const sent = checkQueued(steps, run.held);
  checkEdited(steps, sent[1]);
  checkCancelled(steps, sent);
  checkPromoted(steps, run.held, sent[1]);
  checkFile(steps);
  checkStopped(steps);
  checkIdle(steps);
  checkTurns(steps, run.held, sent[1]);
  checkLater(steps);
  checkEvents(run, sent[1], storyTurns(run, steps, sent));
  checkNode(run);
});
