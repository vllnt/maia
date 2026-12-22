import { STATE_WORDS } from "../../../words";
import type { PreviewData, SessionRow, SessionStatus } from "../..";
import { questionOf } from "../../sessions-panel";

/**
 * Workspace Home's list: every Session of every Project in the Workspace,
 * and the Sessions in no Project, as one list in status groups. Pure: the
 * page passes the frame's data and draws what this returns.
 */

/** A Home group, in display order. A failure has its own group here; the needs-you count still counts it (`waitingOf`). */
export type HomeGroupId = "done" | "failed" | "idle" | "needs-you" | "running";

export const HOME_GROUPS: readonly {
  readonly id: HomeGroupId;
  readonly label: string;
}[] = [
  { id: "needs-you", label: STATE_WORDS.needsYou },
  { id: "running", label: STATE_WORDS.working },
  { id: "idle", label: STATE_WORDS.ready },
  { id: "done", label: STATE_WORDS.finished },
  { id: "failed", label: STATE_WORDS.failed },
];

export const HOME_GROUP_IDS: ReadonlySet<string> = new Set(
  HOME_GROUPS.map(({ id }) => id),
);

/** The Home group a Session status falls in. */
export const homeGroupOf = (status: SessionStatus): HomeGroupId => {
  switch (status) {
    case "done":
      return "done";
    case "failed":
      return "failed";
    case "needs-you":
      return "needs-you";
    case "running":
      return "running";
    case "idle":
    case "unread":
      return "idle";
  }
};

/** The chip of a Session in no Project. */
export const NO_PROJECT_NAME = "No Project";

/** One row of Home: the Session, the Project it sits in, and the one short line it ends with. */
export type HomeRow = {
  /** Why the latest turn failed, first line, when the page read it. */
  readonly failure?: string;
  /** The question, the error or the latest answer; empty when the page read none. */
  readonly line: string;
  /** Absent for a Session in no Project. */
  readonly projectId?: string;
  readonly projectName: string;
  readonly session: SessionRow;
};

/** The first non-empty line of a text, trimmed; empty when it has none. */
export const firstLine = (text: string | undefined): string =>
  (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? "";

/**
 * Whether the rows name their Project: when they hold more than one. A
 * Workspace with one Project, or a list filtered to one, shows no chip.
 */
export const showsProjectChips = (rows: readonly HomeRow[]): boolean =>
  new Set(rows.map(({ projectId }) => projectId ?? "")).size > 1;

const failureOf = (
  session: SessionRow,
  turns: PreviewData["turns"],
): string | undefined => {
  if (session.status !== "failed") return undefined;
  const turn = turns?.[session.id];
  const reason = turn?.kind === "failed" ? firstLine(turn.reason) : "";
  return reason === "" ? undefined : reason;
};

/**
 * The row's last line: the question a needs-you Session asks, the error of
 * a failed one, what a running one does, else the latest answer's first
 * line. A line the page did not read is empty, and the row leaves it out.
 */
export const lastLineOf = (session: SessionRow, failure?: string): string => {
  const status = firstLine(session.statusLine);
  switch (session.status) {
    case "needs-you":
      return firstLine(questionOf(session)) || status || "Asked you a question";
    case "failed":
      // The red pill says Failed; the line keeps the cause, when the page read one, else a status line that says more.
      return failure ?? (status === STATE_WORDS.failed ? "" : status);
    case "running":
      return status || STATE_WORDS.working;
    case "done":
    case "idle":
    case "unread":
      return firstLine(session.result);
  }
};

const rowOf = (
  session: SessionRow,
  project: { readonly id?: string; readonly name: string },
  turns: PreviewData["turns"],
): HomeRow => {
  const failure = failureOf(session, turns);
  return {
    ...(failure === undefined ? {} : { failure }),
    line: lastLineOf(session, failure),
    ...(project.id === undefined ? {} : { projectId: project.id }),
    projectName: project.name,
    session,
  };
};

/** Every Session of the data as a Home row: each Project's, then those in no Project. */
export const homeRowsOf = (
  data: Pick<PreviewData, "looseSessions" | "projects" | "turns">,
): readonly HomeRow[] => [
  ...data.projects.flatMap((project) =>
    project.sessions.map((session) => rowOf(session, project, data.turns)),
  ),
  ...(data.looseSessions ?? []).map((session) =>
    rowOf(session, { name: NO_PROJECT_NAME }, data.turns),
  ),
];

const timeOf = ({ session }: HomeRow): number => {
  const at =
    session.updatedAt === undefined
      ? Number.NaN
      : Date.parse(session.updatedAt);
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
};

/** Newest change first; rows with no time keep their input order after the rest. */
export const newestFirst = (rows: readonly HomeRow[]): readonly HomeRow[] =>
  rows
    .map((row, index) => ({ at: timeOf(row), index, row }))
    .toSorted((a, b) => b.at - a.at || a.index - b.index)
    .map(({ row }) => row);

/**
 * What Home shows: why a failed read failed (never "no Sessions"), the
 * empty Workspace, a filter that keeps nothing, or the list.
 */
export type HomeView = "empty" | "failed" | "list" | "no-match";

export const homeViewOf = ({
  failed,
  listed,
  shown,
}: {
  /** The Node's read of the Sessions failed and the page holds none it read before. */
  readonly failed: boolean;
  readonly listed: number;
  readonly shown: number;
}): HomeView => {
  if (failed) return "failed";
  if (listed === 0) return "empty";
  return shown === 0 ? "no-match" : "list";
};

export type HomeGroup = {
  readonly id: HomeGroupId;
  readonly label: string;
  readonly rows: readonly HomeRow[];
};

/** The groups in display order, newest first within each; an empty group goes. */
export const homeGroupsOf = (rows: readonly HomeRow[]): readonly HomeGroup[] =>
  HOME_GROUPS.map(({ id, label }) => ({
    id,
    label,
    rows: newestFirst(
      rows.filter(({ session }) => homeGroupOf(session.status) === id),
    ),
  })).filter(({ rows: own }) => own.length > 0);
