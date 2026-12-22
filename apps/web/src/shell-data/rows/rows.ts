import { EXECUTOR_IDS } from "@maiaos/sdk";

import type {
  ExecutorKind,
  SessionRow,
  SessionStatus as ViewStatus,
  SessionWait,
} from "../../preview-shell";
import {
  bucketOf,
  failureDetailOf,
  IDLE_REASON,
  inputKindOf,
  markOf,
  reasonOf,
  recoveryOf,
  relativeAge,
  type SessionEntry,
  statusOf,
  titleOf,
} from "../../session-state";

/** What a Session paused by its account's usage limits says (`status: rate_limited`). */
export const PAUSED_REASON = "Paused for usage limits";

/** The neutral glyph the shell draws for an executor id; Maia's own runtimes and unknown ids share one. */
export const glyphOf = (executorId?: string): ExecutorKind => {
  if (executorId === EXECUTOR_IDS.claudeCode) return "alpha";
  return executorId === EXECUTOR_IDS.codex ? "beta" : "gamma";
};

/**
 * The shell's status of a listed Session, from the same reading the Threads
 * sections use (`markOf`, `bucketOf`), so the two never disagree. The Node
 * has no per-person unread yet, so a Session is never `unread` here.
 */
export const viewStatusOf = (entry: SessionEntry): ViewStatus => {
  const mark = markOf(entry);
  if (mark === "input") return "needs-you";
  if (mark === "blocked") return "failed";
  switch (bucketOf(entry)) {
    case "done":
      return "done";
    case "working":
      return "running";
    case "idle":
      return "idle";
    case "needsYou":
      return "needs-you";
  }
};

/** What a Session the Node relaunches after a restart, a crash or an update says. */
export const RECOVERING = "Recovering";

const WORKING_LINES: Readonly<Record<string, string>> = {
  compacting: "Compacting context",
  starting: "Starting",
};

/** The one line under a row's title: why it needs you, what it does, or empty for a finished one. */
export const statusLineOf = (entry: SessionEntry): string => {
  const reason = reasonOf(entry);
  if (reason !== undefined) return reason;
  if (statusOf(entry.session) === "rate_limited") return PAUSED_REASON;
  switch (viewStatusOf(entry)) {
    case "running":
      return recoveryOf(entry.session) === "recovering"
        ? RECOVERING
        : (WORKING_LINES[statusOf(entry.session)] ?? "Working");
    case "done":
      return "";
    case "failed":
    case "idle":
    case "needs-you":
    case "unread":
      return IDLE_REASON;
  }
};

const WEEK = 7 * 24 * 60 * 60 * 1000;

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * The age the Sessions panel shows: `19m ago` within a week, else the UTC
 * date as `MM/DD/YYYY`, so a render never depends on the reader's zone. A
 * value that is not an instant reads empty.
 */
export const whenText = (instant: string, now: number): string => {
  const then = Date.parse(instant);
  if (Number.isNaN(then)) return "";
  if (now - then < WEEK) {
    const age = relativeAge(instant, now);
    return age === "now" ? "just now" : `${age} ago`;
  }
  const date = new Date(then);
  return `${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())}/${String(date.getUTCFullYear())}`;
};

/**
 * Whether a row shows its latest answer as its summary: a finished Session
 * and one that waits for the next message. A running row's latest step
 * needs the Node's live step stream (G01).
 */
export const showsLatestAnswer = (status: ViewStatus) =>
  status === "done" || status === "idle";

/** The first non-empty line of a completed turn's answer: a row's result. */
export const resultLineOf = (responseText?: string): string =>
  (responseText ?? "")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? "";

/**
 * What a Session that waits on an answer waits on, with the approval id of
 * its open prompt. A listed prompt carries no text (`session.list` leaves
 * `summary` and `options` out), so a surface reads them by that id.
 */
export const waitOf = (entry: SessionEntry): SessionWait | undefined => {
  const kind = inputKindOf(entry);
  if (kind === undefined) return undefined;
  const requestId = entry.session.prompt?.approvalId;
  return requestId === undefined ? { kind } : { kind, requestId };
};

/** The Node's own words for a failed Session, as a spread; none for any other. */
const detailOf = (entry: SessionEntry) => {
  const detail = failureDetailOf(entry);
  return detail === undefined ? {} : { detail };
};

/** The glyph of the Session's executor, and its id when the record names one. */
const executorOf = ({
  executor,
}: SessionEntry["session"]): Pick<SessionRow, "executor" | "executorId"> => ({
  executor: glyphOf(executor?.kind),
  ...(executor === undefined ? {} : { executorId: executor.kind }),
});

/** A person's marks on the Session, as a spread: archived, pinned, unread, snoozed. */
const marksOf = ({
  archivedAt,
  pinnedAt,
  snoozedUntil,
  unread,
}: SessionEntry["session"]): Pick<
  SessionRow,
  "archived" | "pinned" | "snoozedUntil" | "unread"
> => ({
  ...(archivedAt === undefined ? {} : { archived: true }),
  ...(pinnedAt === undefined ? {} : { pinned: true }),
  ...(snoozedUntil === undefined ? {} : { snoozedUntil }),
  ...(unread === true ? { unread: true } : {}),
});

const usageLimitOf = (
  limit: SessionEntry["session"]["usageLimit"],
): Pick<SessionRow, "usageLimit"> =>
  limit === undefined
    ? {}
    : {
        usageLimit: {
          canResume: limit.replayable,
          ...(limit.resetAt === undefined ? {} : { resetAt: limit.resetAt }),
          snoozed: limit.snoozed,
          turnId: limit.turnId,
        },
      };

/**
 * One listed Session as a row of the rail and the Sessions panel. `result`
 * is the first line of its latest completed turn, for a done or idle row,
 * when the page read one; the
 * question shows when the record carries the prompt's text.
 */
export const sessionRowOf = (
  entry: SessionEntry,
  now: number,
  result = "",
): SessionRow => {
  const { goal, session } = entry;
  const status = viewStatusOf(entry);
  const question = status === "needs-you" ? session.prompt?.summary : undefined;
  const waitsFor = waitOf(entry);
  return {
    age: relativeAge(session.updatedAt, now),
    ...marksOf(session),
    ...(session.worktree === undefined
      ? {}
      : { branch: session.worktree.branch }),
    ...detailOf(entry),
    ...executorOf(session),
    ...(goal === undefined ? {} : { goal }),
    id: session.id,
    ...(question === undefined ? {} : { question }),
    result: showsLatestAnswer(status) ? result : "",
    status,
    statusLine: statusLineOf(entry),
    title: titleOf(entry),
    updatedAt: session.updatedAt,
    ...usageLimitOf(session.usageLimit),
    ...(waitsFor === undefined ? {} : { waitsFor }),
    when: whenText(session.updatedAt, now),
  };
};

/** The count of each parent's child Sessions that work now, by the parent's id. */
export const runningChildrenOf = (
  entries: readonly SessionEntry[],
): ReadonlyMap<string, number> =>
  entries.reduce((counts, entry) => {
    const parent = entry.session.parentSessionId;
    return parent === undefined || viewStatusOf(entry) !== "running"
      ? counts
      : new Map(counts).set(parent, (counts.get(parent) ?? 0) + 1);
  }, new Map<string, number>());

/** The row with the count of its children that work now, when any does. */
export const withRunningChildren = (
  row: SessionRow,
  counts: ReadonlyMap<string, number>,
): SessionRow => {
  const runningChildren = counts.get(row.id);
  return runningChildren === undefined ? row : { ...row, runningChildren };
};
