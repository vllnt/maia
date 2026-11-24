import type {
  BoardActor,
  BoardTaskCancelResult,
  BoardTaskClaimResult,
  BoardTaskCompleteResult,
  BoardTaskCreateResult,
  BoardTaskFailResult,
  BoardTaskListResult,
  BoardTaskReleaseResult,
  BoardTaskRenewResult,
  BoardTaskReopenResult,
  BoardTaskShowResult,
  BoardTaskSummary,
} from "@maiaos/sdk";

import {
  block,
  cell,
  formatRows,
  withNextPage,
} from "../../command-line/emit/index.js";

export type BoardCliResult =
  | BoardTaskCancelResult
  | BoardTaskClaimResult
  | BoardTaskCompleteResult
  | BoardTaskCreateResult
  | BoardTaskFailResult
  | BoardTaskListResult
  | BoardTaskReleaseResult
  | BoardTaskRenewResult
  | BoardTaskReopenResult
  | BoardTaskShowResult;

/** JSON output is the lossless SDK result; text keeps one line per task. A read echoes its `--as` agent. */
export type CliBoardResult = {
  readonly as?: string;
  readonly command: BoardCliResult["method"];
  readonly result: BoardCliResult;
};

/** `<agent> via <principal>` when an agent acts, else the principal. */
const actorText = (actor: BoardActor): string =>
  actor.kind === "session"
    ? `${actor.agent} via ${actor.via.id}${actor.sessionId === undefined ? "" : ` (${actor.sessionId})`}`
    : actor.id;

const claimantText = (task: BoardTaskSummary): string =>
  task.claim === undefined ? "-" : cell(actorText(task.claim.claimant));

const taskLine = (task: BoardTaskSummary): string =>
  `${task.id}\t${task.state}\trevision=${task.revision}\t${task.path}\t${cell(task.title)}`;

const taskRow = (task: BoardTaskSummary): string =>
  `${task.id}\t${task.state}\t${task.revision}\t${task.path}\t${claimantText(task)}\t${cell(task.title)}`;

/** The claim a person settles with: who holds it and until when. */
const claimLines = (task: BoardTaskSummary): readonly string[] =>
  task.claim === undefined
    ? []
    : [
        `claimant: ${claimantText(task)}`,
        `lease until: ${task.claim.leaseExpiresAt}`,
      ];

const listLines = (result: BoardTaskListResult): readonly string[] => [
  withNextPage(
    formatRows(result.items, taskRow, {
      empty: "No board tasks.",
      headers: ["TASK", "STATE", "REVISION", "PATH", "CLAIMANT", "TITLE"],
    }),
    result.nextCursor,
  ).trimEnd(),
];

/** The task, its claim and outcome, then each message of its thread. */
const showLines = ({
  messages,
  task,
}: BoardTaskShowResult): readonly string[] => [
  taskLine(task),
  ...claimLines(task),
  ...(task.result === undefined ? [] : [`result: ${cell(task.result)}`]),
  ...(task.reason === undefined ? [] : [`reason: ${cell(task.reason)}`]),
  ...messages.flatMap((message) => [
    "",
    `${message.id}\t${message.createdAt}\t${message.author === undefined ? "-" : cell(actorText(message.author))}`,
    block(message.text),
  ]),
];

const lines = (result: BoardCliResult): readonly string[] => {
  switch (result.method) {
    case "board.task.claim":
      return [
        taskLine(result.task),
        ...claimLines(result.task),
        `claim token: ${result.claimToken}`,
      ];
    case "board.task.renew":
      return [taskLine(result.task), ...claimLines(result.task)];
    case "board.task.list":
      return listLines(result);
    case "board.task.show":
      return showLines(result);
    case "board.task.cancel":
    case "board.task.complete":
    case "board.task.create":
    case "board.task.fail":
    case "board.task.release":
    case "board.task.reopen":
      return [taskLine(result.task)];
  }
};

export const formatBoardResult = ({ as, result }: CliBoardResult): string =>
  `${[...lines(result), ...(as === undefined ? [] : [`as: ${cell(as)}`])].join("\n")}\n`;

const SHOW_TASK = "maia board tasks show <task-id>";

/** What to run after a refusal, so a person or an agent knows the next step. */
const NEXT_STEP: ReadonlyMap<string, string> = new Map([
  ["board_ledger_owned", "maia run ledger task show <task-id> --run <run-id>"],
  ["board_limit_exceeded", "maia board tasks create --help"],
  [
    "board_no_ready_task",
    "maia board tasks list --workspace <workspace-id> --state ready",
  ],
  ["board_revision_conflict", SHOW_TASK],
  ["board_state_conflict", SHOW_TASK],
  ["claim_lost", SHOW_TASK],
  ["role_denied", "maia context show"],
  ["storage_conflict", "maia receipt show <command-id>"],
]);

/** `Reason: <code>.` for every board refusal, then `Next: <command>` when the CLI knows a next step, with the ids the request named. */
export const boardRefusalHint = (
  code: string,
  named: { readonly commandId?: string; readonly taskId?: string } = {},
): string => {
  const next = NEXT_STEP.get(code);
  if (next === undefined) return `Reason: ${code}.`;
  const command = [
    ["<task-id>", named.taskId],
    ["<command-id>", named.commandId],
  ].reduce(
    (text, [placeholder = "", id]) =>
      id === undefined ? text : text.replace(placeholder, id),
    next,
  );
  return `Reason: ${code}. Next: ${command}`;
};
