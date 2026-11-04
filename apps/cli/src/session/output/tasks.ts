import type { SessionCreationOutcome, SessionListResult } from "@maiaos/sdk";

import { formatMerged } from "../../address-space/index.js";
import {
  cell,
  fields,
  formatRows,
  labelCells,
  tab,
  withNextPage,
} from "../../command-line/index.js";
import type { ListedNode } from "../../fleet/index.js";

import { formatFailureCell } from "./failure.js";

/**
 * One task's Session as the CLI reports it: the Node's receipt of each step
 * that committed, and in `recovery` the command to reconcile.
 */
export type CliSessionTaskItem = {
  readonly error?: SessionCreationOutcome["error"];
  readonly line: number;
  readonly receipts: SessionCreationOutcome["receipts"];
  readonly recovery?: { readonly commandId: string };
  readonly sessionId?: string;
  readonly stage: SessionCreationOutcome["stage"];
  readonly turnId?: string;
};

export type CliSessionTasksResult = {
  readonly items: readonly CliSessionTaskItem[];
  readonly workspaceId: string;
};

const failureDetail = ({
  failure,
  message,
}: NonNullable<CliSessionTaskItem["error"]>): string | undefined => {
  if (failure !== undefined) return formatFailureCell(failure);
  return message === undefined ? undefined : cell(message);
};

const failure = ({ error }: CliSessionTaskItem): string | undefined => {
  if (error === undefined) return undefined;
  const detail = failureDetail(error);
  return `${error.operationId}:${error.code ?? error.kind}${detail === undefined ? "" : ` (${detail})`}`;
};

/**
 * One task prints labeled lines; a batch prints a table with a row per task.
 * An unknown task names the command ID to reconcile with `receipt show`.
 * Receipt IDs are in `--json`.
 */
export const formatSessionTasks = ({ items }: CliSessionTasksResult): string =>
  items.length === 1
    ? items
        .map((item) =>
          fields([
            ["stage", item.stage],
            ["session", item.sessionId],
            ["turn", item.turnId],
            ["command", item.recovery?.commandId],
            ["error", failure(item)],
          ]),
        )
        .join("")
    : formatRows(
        items,
        (item) =>
          tab([
            item.line,
            item.stage,
            item.sessionId ?? "-",
            item.turnId ?? "-",
            item.recovery?.commandId ?? "-",
            failure(item) ?? "-",
          ]),
        {
          empty: "",
          headers: ["LINE", "STAGE", "SESSION", "TURN", "COMMAND", "ERROR"],
        },
      );

type ListedSession = SessionListResult["items"][number];

const SESSION_HEADERS = [
  "SESSION",
  "STATE",
  "ACTIVITY",
  "STATUS",
  "WORKSPACE",
  "ATTENTION",
  "CONTAINMENT",
  "TITLE",
  "LABELS",
  "LAST ACTIVE",
];

/** The activity, with `done` for an idle Session whose status is `done`. */
export const activityLabel = (
  session: Pick<ListedSession, "activity" | "latestTurnState" | "status">,
): string => {
  const completed =
    session.status === undefined
      ? session.latestTurnState === "completed"
      : session.status === "done";
  return session.activity === "idle" && completed
    ? "done"
    : (session.activity ?? "-");
};

/** A `SETTLED` column with the reason, present when the list filtered for settled Sessions. */
const sessionHeaders = (items: readonly ListedSession[]): readonly string[] =>
  items.some((session) => session.settledReason !== undefined)
    ? [...SESSION_HEADERS, "SETTLED"]
    : SESSION_HEADERS;

const settledCells = (
  session: ListedSession,
  headers: readonly string[],
): readonly string[] =>
  headers.length > SESSION_HEADERS.length ? [session.settledReason ?? "-"] : [];

const sessionCells = (
  session: ListedSession,
  attention: string | undefined,
): readonly string[] => [
  session.id,
  session.state,
  activityLabel(session),
  session.status ?? "-",
  session.workspaceId,
  attention ?? "-",
  session.containment ?? "-",
  cell(session.title ?? "-"),
  labelCells(session.labels),
  session.updatedAt,
];

/** A table of Sessions: ID, state, Workspace, why one needs a person, `none` for a host-authority Session, title, labels and when the Session last changed. */
export const formatSessionList = (result: SessionListResult): string => {
  const attention = new Map(
    (result.attention ?? []).map((item) => [item.sessionId, item.attention]),
  );
  const headers = sessionHeaders(result.items);
  return withNextPage(
    formatRows(
      result.items,
      (session) =>
        tab([
          ...sessionCells(session, attention.get(session.id)),
          ...settledCells(session, headers),
        ]),
      { empty: "No Sessions.", headers },
    ),
    result.nextCursor,
  );
};

type Labeled<TValue> = TValue & { readonly node: string };

/** Every Node's Sessions and attention, each labeled with its Node, and each Node's next page or failure. */
export type CliSessionList = {
  readonly attention?: readonly Labeled<
    NonNullable<SessionListResult["attention"]>[number]
  >[];
  readonly items: readonly Labeled<ListedSession>[];
  readonly method: "session.list";
  readonly nodes: readonly ListedNode[];
};

const sessionKey = (node: string, id: string) => `${node} ${id}`;

/** A merged list leads with a NODE column and ends with each Node's next page or failure. */
export const formatMergedSessions = ({
  result,
}: {
  readonly result: CliSessionList;
}): string => {
  const attention = new Map(
    (result.attention ?? []).map((item) => [
      sessionKey(item.node, item.sessionId),
      item.attention,
    ]),
  );
  const headers = sessionHeaders(result.items);
  return formatMerged(
    result,
    (session) =>
      tab([
        ...sessionCells(
          session,
          attention.get(sessionKey(session.node, session.id)),
        ),
        ...settledCells(session, headers),
      ]),
    { empty: "No Sessions.", headers },
  );
};
