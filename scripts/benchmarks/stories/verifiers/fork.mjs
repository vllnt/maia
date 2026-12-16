import { readFileSync } from "node:fs";

import {
  environment,
  expect,
  read,
  sessions,
  unsupported,
  verify,
} from "../verify.mjs";

/**
 * What the runner did, from the record it writes (`MAIA_BENCH_EXPECTED`, a
 * JSON file): the source Session and its three turns, the fork after the
 * second turn and the fork that reran it, what the Node held for the
 * source before the forks and after them, and the coding Session with its
 * fork's refusal.
 * @typedef {Readonly<{ latestTurnId: string; messages: ReadonlyArray<Readonly<{ role: string; text: string }>>; revision: string }>} Snapshot
 * @typedef {Readonly<{ afterForks: Snapshot; before: Snapshot; coding: string; fork: string; refusal: string; rerun: string; source: string; turns: ReadonlyArray<string> }>} Run
 * @typedef {Readonly<{ handoffFrom?: string; role: string; text: string }>} Message
 */

/** The source's three turns, the first fork's message, the rerun's edited text and the source's turn after the forks, as the runner sends them. */
const PROMPTS = [
  "Remember the codeword marigold.",
  "Remember the word bravo.",
  "Remember the word charlie.",
];
const ASK = "Which codeword were you told?";
const EDIT = "Remember the word zulu.";
const AGAIN = "Are you still there?";

/** @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined)
    unsupported("no record of the run names the Sessions to check");
  /** @type {Run} */
  const record = JSON.parse(readFileSync(path, "utf8"));
  return record;
};

/** A Session's newest turn, with its text. @param {string} session */
const newestTurn = (session) =>
  read(
    "session",
    "turn",
    "show",
    "--session",
    session,
    "--latest",
    "--include-content",
  ).turn;

/** A Session's history messages. @param {string} session @returns {ReadonlyArray<Message>} */
const history = (session) =>
  /** @type {{ messages: ReadonlyArray<Message> }} */ (
    /** @type {unknown} */ (read("session", "history", "read", session))
  ).messages;

/**
 * A fork's history: `last` handed off from the source as its one user
 * message.
 * @param {string} what @param {Readonly<{ last: string; session: string; source: string }>} fork
 */
const soleHandoff = (what, { last, session, source }) => {
  const messages = history(session);
  const asked = messages.filter(({ role }) => role === "user").length;
  expect(
    asked === 1,
    `${what}'s history holds ${String(asked)} user messages, not its one handoff`,
  );
  const [first] = messages;
  expect(
    first?.handoffFrom === source && first.text === last,
    `${what}'s history does not show "${last}" handed off from the source: ${JSON.stringify(first)?.slice(0, 200)}`,
  );
};

/**
 * A fork's first message: the turn the Node ran holds a handoff of the
 * source's turns `held`, none of `left`, and ends with `last`; the
 * history shows `last` alone, naming the source, as its one user message.
 * @param {string} what @param {Readonly<{ held: ReadonlyArray<string>; last: string; left: ReadonlyArray<string>; session: string; source: string }>} fork
 */
const handedOff = (what, { held, last, left, session, source }) => {
  const turn = newestTurn(session);
  const input = turn?.input?.text ?? "";
  held.forEach((prompt) => {
    expect(
      input.includes(prompt),
      `${what} lacks the source's turn "${prompt}"`,
    );
  });
  left.forEach((prompt) => {
    expect(
      !input.includes(prompt),
      `${what} holds "${prompt}", a turn past its fork point`,
    );
  });
  expect(
    input.trimEnd().endsWith(last),
    `${what}'s first message does not end with "${last}"`,
  );
  expect(
    typeof turn?.responseText === "string" && turn.responseText !== "",
    `${what} never answered`,
  );
  soleHandoff(what, { last, session, source });
};

/** A value the runner read from the Node: a non-empty text, not a missing one or one written as text. @param {unknown} value */
const named = (value) =>
  typeof value === "string" &&
  value !== "" &&
  value !== "undefined" &&
  value !== "null";

/**
 * The source as the runner read it before the forks: its three turns and
 * their answers, its revision and its newest turn, so an empty snapshot
 * never compares equal to another empty one.
 * @param {Snapshot} before
 */
const fullSnapshot = ({ latestTurnId, messages, revision }) => {
  const turns = 2 * PROMPTS.length;
  expect(
    messages.length >= turns,
    `the source's history before the forks holds ${String(messages.length)} messages, not the ${String(turns)} of its three turns`,
  );
  expect(
    named(revision) && named(latestTurnId),
    `the source's snapshot names no revision or newest turn: revision ${revision}, newest turn ${latestTurnId}`,
  );
};

/**
 * The source after both forks: the same revision, newest turn and history
 * as before them, and it then answered a new turn, with its earlier
 * history unchanged.
 * @param {Run} run
 */
const sourceKept = ({ afterForks, before, source }) => {
  fullSnapshot(before);
  expect(
    named(afterForks.revision) && named(afterForks.latestTurnId),
    `the source after the forks names no revision or newest turn: revision ${afterForks.revision}, newest turn ${afterForks.latestTurnId}`,
  );
  expect(
    afterForks.revision === before.revision &&
      afterForks.latestTurnId === before.latestTurnId,
    `a fork changed the source: revision ${before.revision} to ${afterForks.revision}, newest turn ${before.latestTurnId} to ${afterForks.latestTurnId}`,
  );
  expect(
    JSON.stringify(afterForks.messages) === JSON.stringify(before.messages),
    "a fork changed the source's history",
  );
  const now = history(source).map(({ role, text }) => ({ role, text }));
  expect(
    JSON.stringify(now.slice(0, before.messages.length)) ===
      JSON.stringify(before.messages),
    "the source's earlier history changed",
  );
  const turn = newestTurn(source);
  expect(
    turn?.input?.text === AGAIN &&
      typeof turn.responseText === "string" &&
      turn.responseText !== "",
    "the source did not answer a new turn after the forks",
  );
};

/**
 * The coding Session's fork at an older turn: refused with the newest-turn
 * reason, and no Session made for it.
 * @param {Run} run
 */
const codingRefused = ({ coding, fork, refusal, rerun, source }) => {
  expect(
    refusal.includes("forks at its newest turn"),
    `the coding Session forked at an older turn: ${refusal.slice(0, 200)}`,
  );
  const known = new Set([coding, fork, rerun, source]);
  const others = sessions().filter(({ id }) => !known.has(id));
  expect(
    others.length === 0,
    `a Session the story did not expect: ${others.map(({ id }) => id).join(", ")}`,
  );
};

/**
 * Run against the Node of the fork story: a fork after the source's second
 * turn holds the first two turns and nothing after, then its message; a
 * fork that reruns the second turn with edited text holds the first turn
 * alone, then the edit; both name the source in their history; neither
 * changes the source, which answers again; a coding Session never forks at
 * an older turn.
 */
verify(import.meta.url, () => {
  const run = recorded();
  const [first = "", second = "", third = ""] = PROMPTS;
  handedOff("the fork", {
    held: [first, second],
    last: ASK,
    left: [third],
    session: run.fork,
    source: run.source,
  });
  handedOff("the rerun fork", {
    held: [first],
    last: EDIT,
    left: [second, third],
    session: run.rerun,
    source: run.source,
  });
  sourceKept(run);
  codingRefused(run);
});
