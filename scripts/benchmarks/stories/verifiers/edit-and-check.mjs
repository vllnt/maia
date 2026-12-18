import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): the
 * Session and its turn, the file the plan names (`path`, relative to the
 * Session's folder) with its `content`, and the check the plan runs
 * there, as an argument list. The verifier reads the rest from the Node.
 * @typedef {Readonly<{ check?: unknown; content?: unknown; path?: unknown; session?: unknown; turn?: unknown }>} Run
 * @typedef {Readonly<{ check: ReadonlyArray<string>; content: string; path: string; session: string; turn: string }>} Plan
 * @typedef {Readonly<{ role?: unknown; text?: unknown; toolName?: unknown; toolOutcome?: unknown; turnId?: unknown }>} Message
 * @typedef {Readonly<{ baseRevision?: unknown; branch?: unknown }>} Worktree
 * @typedef {Readonly<{ baseRevision?: unknown; branch?: unknown; files?: ReadonlyArray<{ path?: unknown; status?: unknown }>; patch?: unknown; sessionId?: unknown }>} Diff
 */

/** A value as JSON text, for a reason. @param {unknown} value */
const shown = (value) => JSON.stringify(value) ?? "nothing";

/** Whether a value is a string with at least one character. @param {unknown} value @returns {value is string} */
const isNamed = (value) => typeof value === "string" && value !== "";

/** Whether a value is a list of one or more strings. @param {unknown} value @returns {value is ReadonlyArray<string>} */
const isCommand = (value) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((part) => typeof part === "string");

/** The runner's record, each field checked before the verifier reads the Node. @returns {Plan} */
const recorded = () => {
  const file = environment("MAIA_BENCH_EXPECTED");
  if (file === undefined) unsupported("the runner recorded no edit");
  /** @type {Run} */
  const { check, content, path, session, turn } = JSON.parse(
    readFileSync(file, "utf8"),
  );
  expect(isNamed(session), "the runner recorded no Session");
  expect(isNamed(turn), "the runner recorded no turn");
  expect(isNamed(path), "the runner recorded no file to write");
  expect(typeof content === "string", "the runner recorded no content");
  expect(isCommand(check), "the runner recorded no check");
  return { check, content, path, session, turn };
};

/**
 * The Node shows the recorded Session with the recorded turn as its
 * newest, completed; returns the Session's worktree.
 * @param {Plan} plan @returns {Worktree}
 */
const turnCompleted = ({ session, turn }) => {
  /** @type {{ session?: { id?: unknown; latestTurnId?: unknown; latestTurnState?: unknown; worktree?: Worktree } }} */
  const held = /** @type {never} */ (read("session", "show", session));
  expect(
    held.session?.id === session,
    `maia session show answered for ${shown(held.session?.id)}, not ${session}`,
  );
  expect(
    held.session.latestTurnId === turn,
    `the Session's newest turn is ${shown(held.session.latestTurnId)}, not the recorded ${turn}`,
  );
  expect(
    held.session.latestTurnState === "completed",
    `the Session's turn is ${shown(held.session.latestTurnState)}, not completed`,
  );
  return held.session.worktree ?? {};
};

/**
 * The patch's section for `path` alone: from its own `diff --git` line,
 * at the start of the patch or of a line, to the next file's, or the end.
 * @param {string} patch @param {string} path
 */
const sectionOf = (patch, path) => {
  const header = `diff --git a/${path} b/${path}\n`;
  const found = patch.startsWith(header) ? 0 : patch.indexOf(`\n${header}`);
  if (found === -1) return "";
  const start = found === 0 ? 0 : found + 1;
  const end = patch.indexOf("\ndiff --git ", start);
  return end === -1 ? patch.slice(start) : patch.slice(start, end + 1);
};

/**
 * The diff the Node answered is the Session's, of its worktree's branch
 * and base when the Session shows them.
 * @param {Diff} diff @param {string} session @param {Worktree} worktree
 */
const diffOfSession = (diff, session, worktree) => {
  expect(
    diff.sessionId === session,
    `maia session diff answered for ${shown(diff.sessionId)}, not ${session}`,
  );
  /** @type {ReadonlyArray<"baseRevision" | "branch">} */ ([
    "branch",
    "baseRevision",
  ]).forEach((key) => {
    expect(
      worktree[key] === undefined || diff[key] === worktree[key],
      `the Session's diff is of ${key} ${shown(diff[key])}, not its worktree's ${shown(worktree[key])}`,
    );
  });
};

/**
 * The Session's diff against its base holds the file, added, and the
 * file's own section of the patch adds each line of its content.
 * @param {Plan} plan @param {Worktree} worktree
 */
const fileInDiff = ({ content, path, session }, worktree) => {
  /** @type {Diff} */
  const diff = /** @type {never} */ (read("session", "diff", session));
  diffOfSession(diff, session, worktree);
  const file = (diff.files ?? []).find((each) => each.path === path);
  expect(
    file !== undefined,
    `the Session's diff holds no ${path}; it changed ${shown((diff.files ?? []).map((each) => each.path))}`,
  );
  expect(
    file.status === "added",
    `the Session's diff has ${path} ${shown(file.status)}, not added`,
  );
  const section = sectionOf(
    typeof diff.patch === "string" ? diff.patch : "",
    path,
  );
  expect(
    section.includes(`\n+++ b/${path}\n`),
    `the Session's patch has no change to ${path}`,
  );
  const written = new Set(section.split("\n"));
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
 * @param {Plan} plan @returns {ReadonlyArray<Message>}
 */
const turnHistory = ({ session, turn }) => {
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
 * file change, the check, which never failed there, and, last, the
 * answer that names both.
 * @param {Plan} plan
 */
const historyHolds = (plan) => {
  const inTurn = turnHistory(plan);
  const command = plan.check.join(" ");
  const change = inTurn.findIndex(
    ({ role, toolName }) => role === "tool" && toolName === "file_change",
  );
  expect(change !== -1, "the Session's turn holds no file change");
  succeeded(inTurn[change], "file change");
  const checks = inTurn.filter(
    ({ role, text, toolName }) =>
      role === "tool" && toolName === "command" && text === command,
  );
  expect(checks.length > 0, `the Session's turn holds no ${shown(command)}`);
  checks.forEach((each) => {
    succeeded(each, shown(command));
  });
  expect(
    inTurn.indexOf(/** @type {Message} */ (checks[0])) > change,
    `the Session ran ${shown(command)} before its file change`,
  );
  const answer = `Edited ${plan.path}; ${command} exited 0`;
  const last = inTurn.at(-1);
  expect(
    last?.role === "assistant" && last.text === answer,
    `the Session's turn does not end with ${shown(answer)}`,
  );
};

verify(import.meta.url, () => {
  const plan = recorded();
  const worktree = turnCompleted(plan);
  fileInDiff(plan, worktree);
  historyHolds(plan);
});
