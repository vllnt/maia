import type { SessionCreationOutcome, SessionListResult } from "@maiaos/sdk";

import {
  cell,
  fields,
  formatRows,
  tab,
  withNextPage,
} from "../../command-line/index.js";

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

const failure = ({ error }: CliSessionTaskItem): string | undefined =>
  error === undefined
    ? undefined
    : `${error.operationId}:${error.code ?? error.kind}${error.failure === undefined ? "" : ` (${formatFailureCell(error.failure)})`}`;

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

/** A table of Sessions: ID, state, Workspace, why one needs a person and title. */
export const formatSessionList = (result: SessionListResult): string => {
  const attention = new Map(
    (result.attention ?? []).map((item) => [item.sessionId, item.attention]),
  );
  return withNextPage(
    formatRows(
      result.items,
      (session) =>
        tab([
          session.id,
          session.state,
          session.workspaceId,
          attention.get(session.id) ?? "-",
          cell(session.title ?? "-"),
        ]),
      {
        empty: "No Sessions.",
        headers: ["SESSION", "STATE", "WORKSPACE", "ATTENTION", "TITLE"],
      },
    ),
    result.nextCursor,
  );
};
