import { STATE_WORDS } from "../../../words";
import type { SessionRow, SessionStatus } from "../..";
import { backgroundLineOf } from "../../session-tab";

/** The dot before a row: a shape and a colour per state. */
export type RowDot = "attention" | "done" | "failed" | "open" | "running";

export const dotOf = (status: SessionStatus): RowDot => {
  switch (status) {
    case "done":
      return "done";

    case "failed":
      return "failed";

    case "needs-you":
      return "attention";

    case "running":
      return "running";

    // Idle and unread Sessions share the hollow ring; the group tells them apart.
    case "idle":
    case "unread":
      return "open";
  }
};

/**
 * The row a key moves the focus to, from row `current` among `count` rows in
 * display order, or `undefined` when the key is not a move. The arrows stop
 * at the first and the last row; Home and End jump to them.
 */
export const nextRowIndex = (
  count: number,
  current: number,
  key: string,
): number | undefined => {
  if (count === 0) return undefined;
  switch (key) {
    case "ArrowDown":
      return Math.min(current + 1, count - 1);
    case "ArrowUp":
      return Math.max(current - 1, 0);
    case "End":
      return count - 1;
    case "Home":
      return 0;
    default:
      return undefined;
  }
};

/**
 * The one row Tab reaches: the row the focus last left, else the selected
 * row, else the first. Tab then leaves the panel and the arrows walk the rows
 * (a roving tab stop, so a long list is one stop, not twenty).
 */
export const tabStopOf = (
  ids: readonly string[],
  focusedId?: string,
  selectedId?: string,
): string | undefined =>
  [focusedId, selectedId].find((id) => id !== undefined && ids.includes(id)) ??
  ids[0];

/** The full question a needs-you Session asks, when the view model carries one. */
export const questionOf = (session: SessionRow): string | undefined => {
  if (session.status !== "needs-you") return undefined;
  const question = session.question?.trim();
  return question === undefined || question === "" ? undefined : question;
};

/** The status in words, for a row whose data carries no line of its own. */
const wordsOf = (status: SessionStatus): string => {
  switch (status) {
    case "done":
      return STATE_WORDS.finished;
    case "failed":
      return STATE_WORDS.failed;
    case "needs-you":
      return "Asked you a question";
    case "running":
      return STATE_WORDS.working;
    case "idle":
    case "unread":
      return STATE_WORDS.ready;
  }
};

/** The one line under a row's title: the result of a done Session, else the status line, else the status in words. A question has its own lines. */
export const lineOf = (session: SessionRow): string => {
  const line =
    [session.result, session.statusLine].find((text) => text.trim() !== "") ??
    wordsOf(session.status);
  // The red pill already says Failed: the line keeps the cause alone.
  return session.status === "failed" && line === STATE_WORDS.failed ? "" : line;
};

/** The quiet line under a row's title, with the background jobs a working Session runs, then ` · <machine>` when the data names the machine the Session runs on. */
export const statusTextOf = (session: SessionRow, runningJobs = 0): string =>
  [backgroundLineOf(lineOf(session), runningJobs), session.machine?.name]
    .filter((part) => part !== undefined && part !== "")
    .join(" · ");

/** The keys and button of a click on a row link. */
export type ClickKeys = {
  readonly altKey: boolean;
  readonly button: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
};

/**
 * Whether a click on a row link opens the Session in place: a plain primary
 * click. A modified or middle click goes to the browser, which opens the link
 * in a new tab or window.
 */
export const isPlainClick = (click: ClickKeys): boolean =>
  click.button === 0 &&
  !click.altKey &&
  !click.ctrlKey &&
  !click.metaKey &&
  !click.shiftKey;

/** What a person does to one Session row: each has a button, a menu item and a key. */
export type RowActionId =
  "archive" | "done" | "pin" | "rename" | "restore" | "snooze";

const ROW_KEYS: Readonly<Record<string, RowActionId>> = {
  d: "done",
  e: "archive",
  f2: "rename",
  h: "snooze",
  p: "pin",
  r: "rename",
  u: "restore",
};

/** The row action a key press on a focused row asks for; none for any other key or with a modifier held. */
export const rowActionOf = ({
  altKey,
  ctrlKey,
  key,
  metaKey,
  shiftKey,
}: {
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly key: string;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}): RowActionId | undefined =>
  altKey || ctrlKey || metaKey || shiftKey
    ? undefined
    : ROW_KEYS[key.toLowerCase()];
