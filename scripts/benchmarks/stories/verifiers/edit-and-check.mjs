import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): the
 * Session and its turn, the file the plan names (`path`, relative to the
 * Session's folder) with its `content`, and the check the plan runs
 * there, as an argument list. The verifier reads the rest from the Node.
 * @typedef {Readonly<{ check?: unknown; content?: unknown; path?: unknown; session?: unknown; turn?: unknown }>} Run
 * @typedef {Readonly<{ role?: unknown; text?: unknown; toolName?: unknown; toolOutcome?: unknown; turnId?: unknown }>} Message
 */

/** The runner's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no edit");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** A value as JSON text, for a reason. @param {unknown} value */
const shown = (value) => JSON.stringify(value) ?? "nothing";

/** Whether a value is a list of one or more strings. @param {unknown} value @returns {value is ReadonlyArray<string>} */
const isCommand = (value) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((part) => typeof part === "string");

/**
 * The Node finished the Session's recorded turn, its newest.
 * @param {string} session @param {unknown} turn
 */
const turnCompleted = (session, turn) => {
  /** @type {{ session?: { latestTurnId?: unknown; latestTurnState?: unknown } }} */
  const held = /** @type {never} */ (read("session", "show", session));
  expect(
    held.session?.latestTurnId === turn,
    `the Session's newest turn is ${shown(held.session?.latestTurnId)}, not the recorded ${shown(turn)}`,
  );
  expect(
    held.session?.latestTurnState === "completed",
    `the Session's turn is ${shown(held.session?.latestTurnState)}, not completed`,
  );
};

/**
 * The Session's diff against its base holds the file, added, with each
 * line of its content.
 * @param {string} session @param {string} path @param {string} content
 */
const fileInDiff = (session, path, content) => {
  /** @type {{ files?: ReadonlyArray<{ path?: unknown; status?: unknown }>; patch?: unknown }} */
  const diff = /** @type {never} */ (read("session", "diff", session));
  const file = (diff.files ?? []).find((each) => each.path === path);
  expect(
    file !== undefined,
    `the Session's diff holds no ${path}; it changed ${shown((diff.files ?? []).map((each) => each.path))}`,
  );
  expect(
    file.status === "added",
    `the Session's diff has ${path} ${shown(file.status)}, not added`,
  );
  const patch = typeof diff.patch === "string" ? diff.patch : "";
  const header = `+++ b/${path}\n`;
  expect(
    patch.includes(header),
    `the Session's patch has no change to ${path}`,
  );
  const written = new Set(patch.slice(patch.indexOf(header)).split("\n"));
  const missing = content
    .split("\n")
    .filter((line) => line !== "" && !written.has(`+${line}`));
  expect(
    missing.length === 0,
    `the Session's patch of ${path} lacks ${shown(missing)}`,
  );
};

/**
 * The Session's history in the recorded turn, oldest first.
 * @param {string} session @param {unknown} turn @returns {ReadonlyArray<Message>}
 */
const turnHistory = (session, turn) => {
  /** @type {{ messages?: ReadonlyArray<Message> }} */
  const history = /** @type {never} */ (
    read("session", "history", "read", session)
  );
  return (history.messages ?? []).filter((message) => message.turnId === turn);
};

/** The tool message succeeded. @param {Message | undefined} message @param {string} what */
const succeeded = (message, what) => {
  expect(
    message?.toolOutcome === "succeeded",
    `the Session's ${what} ${shown(message?.toolOutcome)}, not succeeded`,
  );
};

/**
 * The Session's history holds, in the recorded turn and in order, the
 * file change, the check that succeeded and the answer that names both.
 * @param {Readonly<{ command: string; path: string; session: string; turn: unknown }>} run
 */
const historyHolds = ({ command, path, session, turn }) => {
  const inTurn = turnHistory(session, turn);
  const change = inTurn.findIndex(
    ({ role, toolName }) => role === "tool" && toolName === "file_change",
  );
  expect(change !== -1, "the Session's turn holds no file change");
  succeeded(inTurn[change], "file change");
  const check = inTurn.findIndex(
    ({ role, text, toolName }) =>
      role === "tool" && toolName === "command" && text === command,
  );
  expect(check !== -1, `the Session's turn holds no ${shown(command)}`);
  expect(
    check > change,
    `the Session ran ${shown(command)} before its file change`,
  );
  succeeded(inTurn[check], shown(command));
  const answer = `Edited ${path}; ${command} exited 0`;
  const answered = inTurn.findIndex(
    ({ role, text }) => role === "assistant" && text === answer,
  );
  expect(
    answered > check,
    `the Session's turn does not end with ${shown(answer)}`,
  );
};

verify(import.meta.url, () => {
  const { check, content, path, session, turn } = recorded();
  expect(typeof session === "string", "the runner recorded no Session");
  expect(
    typeof path === "string" && typeof content === "string",
    "the runner recorded no file to write",
  );
  expect(isCommand(check), "the runner recorded no check");
  turnCompleted(session, turn);
  fileInDiff(session, path, content);
  historyHolds({ command: check.join(" "), path, session, turn });
});
