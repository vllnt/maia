import type {
  BoardActor,
  BoardMessage,
  BoardMessagePostResult,
  BoardMessageReplyResult,
  BoardPathReadResult,
  BoardTaskAssignResult,
  BoardTaskCancelResult,
  BoardTaskClaimResult,
  BoardTaskCompleteResult,
  BoardTaskCreateResult,
  BoardTaskFailResult,
  BoardTaskListResult,
  BoardTaskNeedsReplaceResult,
  BoardTaskPlanResult,
  BoardTaskPromoteResult,
  BoardTaskReleaseResult,
  BoardTaskRenewResult,
  BoardTaskReopenResult,
  BoardTaskShowResult,
  BoardTaskSummary,
  BoardTaskUpdateResult,
  BoardThreadShowResult,
  BoardThreadSummary,
} from "@maiaos/sdk";

import {
  block,
  cell,
  formatRows,
  withNextPage,
} from "../../command-line/emit/index.js";

export type BoardCliResult =
  | BoardMessagePostResult
  | BoardMessageReplyResult
  | BoardPathReadResult
  | BoardTaskAssignResult
  | BoardTaskCancelResult
  | BoardTaskClaimResult
  | BoardTaskCompleteResult
  | BoardTaskCreateResult
  | BoardTaskFailResult
  | BoardTaskListResult
  | BoardTaskNeedsReplaceResult
  | BoardTaskPlanResult
  | BoardTaskPromoteResult
  | BoardTaskReleaseResult
  | BoardTaskRenewResult
  | BoardTaskReopenResult
  | BoardTaskShowResult
  | BoardTaskUpdateResult
  | BoardThreadShowResult;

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

/** What the task waits on, the one agent or person that may claim it, and a priority other than normal, when it names them. */
const needsLines = (task: BoardTaskSummary): readonly string[] => [
  ...(task.needs === undefined ? [] : [`needs: ${task.needs.join(" ")}`]),
  ...(task.assignee === undefined ? [] : [`assignee: ${task.assignee}`]),
  ...(task.personAssignee === undefined
    ? []
    : [`person: ${task.personAssignee}`]),
  ...(task.priority === "normal" ? [] : [`priority: ${task.priority}`]),
];

/** One row per planned task, in plan order; a replay says it created nothing. */
const planLines = (result: BoardTaskPlanResult): readonly string[] => [
  formatRows(
    result.tasks,
    (task) => `${task.id}\t${task.key}\t${task.state}\t${task.path}`,
    { empty: "No tasks.", headers: ["TASK", "KEY", "STATE", "PATH"] },
  ).trimEnd(),
  ...(result.delivery === "duplicate"
    ? [`replayed: ${result.commandId} created no task`]
    : []),
];

const taskRow = (task: BoardTaskSummary): string =>
  `${task.id}\t${task.state}\t${task.revision}\t${task.path}\t${claimantText(task)}\t${cell(task.title)}`;

/** The claim a person settles with: who holds it and until when, a lease's end or its Session's. */
const claimLines = (task: BoardTaskSummary): readonly string[] =>
  task.claim === undefined
    ? []
    : [
        `claimant: ${claimantText(task)}`,
        task.claim.leaseExpiresAt === undefined
          ? "held until its Session ends"
          : `lease until: ${task.claim.leaseExpiresAt}`,
      ];

/** Who wrote an activity entry; a synced account shows its login and never acts. */
const activityActorText = (
  actor: BoardTaskShowResult["activity"][number]["actor"],
): string =>
  actor.kind === "external"
    ? `${actor.login} (${actor.provider})`
    : actorText(actor);

/** What changed the task, oldest first: when, what, by whom, from where. */
const activityLines = (
  activity: BoardTaskShowResult["activity"],
): readonly string[] =>
  activity.length === 0
    ? []
    : [
        "",
        "activity:",
        ...activity.map(
          (entry) =>
            `${entry.at}\t${entry.kind}${entry.fields === undefined ? "" : ` ${entry.fields.join(",")}`}\t${cell(activityActorText(entry.actor))}\t${entry.origin}`,
        ),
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

/**
 * One message under its id, time and author. Every body line starts with
 * `| `, so a peer's text can never pass for a header or a field of ours.
 */
const messageLines = (messages: readonly BoardMessage[]): readonly string[] =>
  messages.flatMap((message) => [
    "",
    `${message.id}\t${message.createdAt}\t${message.author === undefined ? "-" : cell(actorText(message.author))}`,
    ...block(message.text)
      .split("\n")
      .map((line) => `| ${line}`),
  ]);

/** Where the next page of messages starts, when there is one. */
const nextPageLines = (nextCursor: string | undefined): readonly string[] =>
  nextCursor === undefined ? [] : ["", `next: --after ${nextCursor}`];

/** The task, its claim and outcome, then a page of the messages of its thread. */
const showLines = ({
  activity,
  messages,
  nextCursor,
  replyCount,
  task,
}: BoardTaskShowResult): readonly string[] => [
  taskLine(task),
  ...needsLines(task),
  ...claimLines(task),
  ...(task.result === undefined ? [] : [`result: ${cell(task.result)}`]),
  ...(task.reason === undefined ? [] : [`reason: ${cell(task.reason)}`]),
  `replies: ${String(replyCount)}`,
  ...activityLines(activity),
  ...messageLines(messages),
  ...nextPageLines(nextCursor),
];

const threadLine = (thread: BoardThreadSummary): string =>
  `${thread.id}\t${thread.state ?? "thread"}\t${thread.path}\treplies=${String(thread.replyCount)}\t${cell(thread.excerpt)}`;

const threadRow = (thread: BoardThreadSummary): string =>
  `${thread.id}\t${thread.state ?? "-"}\t${String(thread.replyCount)}\t${thread.lastActivityAt}\t${thread.path}\t${cell(thread.excerpt)}`;

/** A read for a Session's agent names the agent; a person's read needs no line. */
const readerLines = (actor: BoardActor): readonly string[] =>
  actor.kind === "session" ? [`as: ${cell(actorText(actor))}`] : [];

const pathLines = (result: BoardPathReadResult): readonly string[] => [
  ...readerLines(result.actor),
  withNextPage(
    formatRows(result.items, threadRow, {
      empty: "No board threads.",
      headers: ["THREAD", "STATE", "REPLIES", "ACTIVITY", "PATH", "EXCERPT"],
    }),
    result.nextCursor,
  ).trimEnd(),
];

/** The thread, its task when the thread has one, then its messages and where the next page starts. */
const threadShowLines = ({
  actor,
  messages,
  nextCursor,
  task,
  thread,
}: BoardThreadShowResult): readonly string[] => [
  ...readerLines(actor),
  threadLine(thread),
  `last activity: ${thread.lastActivityAt}`,
  ...(task === undefined ? [] : claimLines(task)),
  ...messageLines(messages),
  ...nextPageLines(nextCursor),
];

const messageResultLines = (
  result: Extract<
    BoardCliResult,
    {
      readonly method:
        | "board.message.post"
        | "board.message.reply"
        | "board.path.read"
        | "board.thread.show";
    }
  >,
): readonly string[] => {
  switch (result.method) {
    case "board.message.post":
      return [`${result.thread.id}\tposted\t${result.thread.path}`];
    case "board.message.reply":
      return [`${result.message.id}\treplied\t${result.message.threadId}`];
    case "board.path.read":
      return pathLines(result);
    case "board.thread.show":
      return threadShowLines(result);
  }
};

const claimResultLines = (
  result: Extract<
    BoardCliResult,
    { readonly method: "board.task.claim" | "board.task.renew" }
  >,
): readonly string[] => [
  taskLine(result.task),
  ...claimLines(result.task),
  ...(result.method === "board.task.claim"
    ? [`claim token: ${result.claimToken}`]
    : []),
];

/** A created or changed task: its line, what it needs and who holds it. */
const changedTaskLines = (task: BoardTaskSummary): readonly string[] => [
  taskLine(task),
  ...needsLines(task),
  ...claimLines(task),
];

const lines = (result: BoardCliResult): readonly string[] => {
  switch (result.method) {
    case "board.message.post":
    case "board.message.reply":
    case "board.path.read":
    case "board.thread.show":
      return messageResultLines(result);
    case "board.task.claim":
    case "board.task.renew":
      return claimResultLines(result);
    case "board.task.list":
      return listLines(result);
    case "board.task.plan":
      return planLines(result);
    case "board.task.show":
      return showLines(result);
    case "board.task.assign":
    case "board.task.create":
    case "board.task.needs.replace":
    case "board.task.promote":
    case "board.task.update":
      return changedTaskLines(result.task);
    case "board.task.cancel":
    case "board.task.complete":
    case "board.task.fail":
    case "board.task.release":
    case "board.task.reopen":
      return [taskLine(result.task)];
  }
};

export const formatBoardResult = ({ as, result }: CliBoardResult): string =>
  `${[...lines(result), ...(as === undefined ? [] : [`as: ${cell(as)}`])].join("\n")}\n`;

const SHOW_TASK = "maia board tasks show <task-id>";

/** The next step every board leaf shares: who the caller is, and what a reused command ID recorded. */
const SHARED_NEXT_STEP = [
  ["role_denied", "maia context show"],
  ["storage_conflict", "maia receipt show <command-id>"],
] as const;

/** What to run after a refusal, so a person or an agent knows the next step. */
const NEXT_STEP: ReadonlyMap<string, string> = new Map([
  ...SHARED_NEXT_STEP,
  ["board_ledger_owned", "maia run ledger task show <task-id> --run <run-id>"],
  ["board_limit_exceeded", "maia board tasks create --help"],
  ["board_needs_invalid", SHOW_TASK],
  [
    "board_no_ready_task",
    "maia board tasks list --workspace <workspace-id> --state ready",
  ],
  ["board_plan_invalid", "maia board tasks plan --help"],
  ["board_revision_conflict", SHOW_TASK],
  ["board_state_conflict", SHOW_TASK],
  ["board_task_assigned", SHOW_TASK],
  ["claim_lost", SHOW_TASK],
]);

const PLACEHOLDERS = [
  ["<command-id>", "commandId"],
  ["<path>", "path"],
  ["<task-id>", "taskId"],
  ["<thread-id>", "threadId"],
  ["<workspace-id>", "workspaceId"],
] as const;

/** `Reason: <code>.`, then `Next: <command>` when there is one, with the ids the request named filled in. */
const refusalHint = (
  code: string,
  next: string | undefined,
  request: object,
): string => {
  if (next === undefined) return `Reason: ${code}.`;
  const command = PLACEHOLDERS.reduce((text, [placeholder, key]) => {
    const value: unknown = Reflect.get(request, key);
    return typeof value === "string" ? text.replace(placeholder, value) : text;
  }, next);
  return `Reason: ${code}. Next: ${command}`;
};

/** The threads under a path; a leaf that names no path keeps `<path>` for the caller to fill. */
const LIST_THREADS = "maia board read <path> --workspace <workspace-id>";

/** The task leaves whose missing resource may not be the task: an assign's task or Agent, and the thread a promote turns into a task. */
const NOT_FOUND_NEXT_STEP = {
  assign: `${SHOW_TASK}, or maia agents list --project <project-id>`,
  promote: LIST_THREADS,
} as const;
export type TaskLeaf = keyof typeof NOT_FOUND_NEXT_STEP;

/** A task leaf's refusal hint, with the command, task and Workspace ids the request named. */
export const boardRefusalHint = (
  code: string,
  named: {
    readonly commandId?: string;
    readonly taskId?: string;
    readonly workspaceId?: string;
  } = {},
  leaf?: TaskLeaf,
): string =>
  refusalHint(
    code,
    code === "resource_not_found" && leaf !== undefined
      ? NOT_FOUND_NEXT_STEP[leaf]
      : NEXT_STEP.get(code),
    named,
  );

/** The leaves that start, answer, list and show threads; each names its own next steps. */
export type MessageLeaf = "post" | "read" | "reply" | "show";

const FIND_WORKSPACE = "maia workspace list --project <project-id>";

/** What to run after a refusal, by leaf; a code with none still names its reason. */
const MESSAGE_NEXT_STEP: Readonly<
  Record<MessageLeaf, ReadonlyMap<string, string>>
> = {
  post: new Map([
    ...SHARED_NEXT_STEP,
    ["board_limit_exceeded", "maia board post --help"],
    ["resource_not_found", FIND_WORKSPACE],
  ]),
  read: new Map([...SHARED_NEXT_STEP, ["resource_not_found", FIND_WORKSPACE]]),
  reply: new Map([
    ...SHARED_NEXT_STEP,
    ["board_limit_exceeded", "maia board reply --help"],
    ["resource_not_found", LIST_THREADS],
  ]),
  show: new Map([...SHARED_NEXT_STEP, ["resource_not_found", LIST_THREADS]]),
};

/** A message leaf's refusal hint, with the request's own ids filled in. */
export const messageRefusalHint = (
  leaf: MessageLeaf,
  code: string,
  request: object,
): string => refusalHint(code, MESSAGE_NEXT_STEP[leaf].get(code), request);
