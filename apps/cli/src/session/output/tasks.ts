import type { SessionCreationOutcome, SessionListResult } from "@maiaos/sdk";

import {
  cell,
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

const failure = ({ error }: CliSessionTaskItem): string =>
  error === undefined
    ? "-"
    : `${error.operationId}:${error.code ?? error.kind}${error.failure === undefined ? "" : ` (${formatFailureCell(error.failure)})`}`;

/** The receipt IDs in step order: create, start, then send. */
const receiptIds = ({ receipts }: CliSessionTaskItem): string => {
  const ids = [receipts.create, receipts.start, receipts.send].flatMap(
    (receipt) => (receipt === undefined ? [] : [receipt.receiptId]),
  );
  return ids.length === 0 ? "-" : ids.join(",");
};

/**
 * One line per task: its line, stage, Session, first turn, failure, receipt
 * IDs and the command ID to reconcile with `receipt show`.
 */
export const formatSessionTasks = (result: CliSessionTasksResult): string =>
  result.items
    .map(
      (item) =>
        `${[
          String(item.line),
          item.stage,
          item.sessionId ?? "-",
          item.turnId ?? "-",
          failure(item),
          receiptIds(item),
          item.recovery?.commandId ?? "-",
        ].join("\t")}\n`,
    )
    .join("");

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
