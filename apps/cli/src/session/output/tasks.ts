import type { SessionCreationOutcome, SessionListResult } from "@maiaos/sdk";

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

const failure = (item: CliSessionTaskItem): string =>
  item.error === undefined
    ? "-"
    : `${item.error.operationId}:${item.error.code ?? item.error.kind}`;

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

/** One line per Session: ID, state, Workspace and why it needs a person, or `-`. */
export const formatSessionList = (result: SessionListResult): string => {
  const attention = new Map(
    (result.attention ?? []).map((item) => [item.sessionId, item.attention]),
  );
  return result.items
    .map(
      (session) =>
        `${session.id}\t${session.state}\t${session.workspaceId}\t${attention.get(session.id) ?? "-"}\n`,
    )
    .join("");
};
