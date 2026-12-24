import type {
  RunLedgerCreateResult,
  RunLedgerListResult,
  RunLedgerRun,
  RunLedgerTaskDispatchResult,
  RunLedgerTaskListResult,
  RunLedgerTaskSettleResult,
  RunLedgerTaskShowResult,
  RunLedgerTaskSummary,
} from "@maiaos/sdk";

import { formatRows, withNextPage } from "../../command-line/emit/index.js";

export type RunLedgerCliResult =
  | RunLedgerCreateResult
  | RunLedgerListResult
  | RunLedgerTaskDispatchResult
  | RunLedgerTaskListResult
  | RunLedgerTaskSettleResult
  | RunLedgerTaskShowResult;

/** JSON output is the lossless SDK result; text keeps one line per Run or Task. */
export type CliRunLedgerResult = {
  readonly command: RunLedgerCliResult["method"];
  readonly result: RunLedgerCliResult;
};

export const isRunLedgerResult = (result: {
  readonly command: string;
}): result is CliRunLedgerResult => result.command.startsWith("run.ledger.");

const runLine = (run: RunLedgerRun): string => {
  const counts = Object.entries(run.taskCounts)
    .filter(([, count]) => count > 0)
    .map(([state, count]) => `${state}=${String(count)}`)
    .join(" ");
  return `${run.id}\t${run.state}\t${counts}`;
};

/** The last dispatch names the Session and turn to watch or settle. */
const taskLine = (task: RunLedgerTaskSummary): string => {
  const last = task.dispatches.at(-1);
  const dispatch =
    last === undefined
      ? ""
      : `\t${last.state}:${last.sessionId}:${last.turnId}`;
  return `${task.id}\t${task.clientKey}\t${task.state}\trevision=${task.revision}\tfailed=${String(task.failedDispatches)}${dispatch}`;
};

/** A task as a table row: the same facts as its line, without labels. */
const taskRow = (task: RunLedgerTaskSummary): string => {
  const last = task.dispatches.at(-1);
  return `${task.id}\t${task.clientKey}\t${task.state}\t${task.revision}\t${String(task.failedDispatches)}\t${last === undefined ? "-" : `${last.state}:${last.sessionId}:${last.turnId}`}`;
};

const lines = (result: RunLedgerCliResult): readonly string[] => {
  switch (result.method) {
    case "run.ledger.create":
      return [runLine(result.run), ...result.tasks.map(taskLine)];
    case "run.ledger.list":
      return [
        withNextPage(
          formatRows(result.items, runLine, {
            empty: "No ledger runs.",
            headers: ["RUN", "STATE", "TASKS"],
          }),
          result.nextCursor,
        ).trimEnd(),
      ];
    case "run.ledger.task.dispatch":
      return [taskLine(result.task), `turn: ${result.turn.id}`];
    case "run.ledger.task.list":
      return [
        runLine(result.run),
        formatRows(result.items, taskRow, {
          empty: "No tasks.",
          headers: ["TASK", "KEY", "STATE", "REVISION", "FAILED", "DISPATCH"],
        }).trimEnd(),
      ];
    case "run.ledger.task.settle":
      return [taskLine(result.task)];
    case "run.ledger.task.show":
      return [taskLine(result.task), result.task.objective];
  }
};

export const formatRunLedgerResult = ({ result }: CliRunLedgerResult): string =>
  `${lines(result).join("\n")}\n`;
